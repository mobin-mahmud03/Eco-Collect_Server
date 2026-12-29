import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";
import { CollectionRequest } from "../models/CollectionRequest.js";
import { RecyclingCenter, type IRecyclingCenter } from "../models/RecyclingCenter.js";
import { createNotification } from "../services/notification.service.js";

const router = Router();
router.use(verifyJwt, requireRole("OPERATOR"));

const scheduleSchema = z.object({
  confirmedDate: z.string().min(1, "Confirmed pickup date is required"),
  confirmedTimeSlot: z.string().trim().min(1, "Pickup time slot is required"),
});

const collectSchema = z.object({
  items: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        actualWeightKg: z.number().positive("Actual weight must be greater than 0"),
      })
    )
    .min(1, "Actual weights are required"),
  proofImage: z.string().url().optional().or(z.literal("")),
  notes: z.string().max(500).optional(),
  collectedAt: z.string().optional(),
});

const recycleSchema = z.object({
  items: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        recyclableWeightKg: z.number().min(0, "Recyclable weight must be >= 0"),
        nonRecyclableWeightKg: z.number().min(0, "Non-recyclable weight must be >= 0"),
        recyclingCenterId: z.string().optional().or(z.literal("")),
        processingNotes: z.string().max(500).optional(),
        processedAt: z.string().optional(),
      })
    )
    .min(1, "At least one item is required"),
});

/**
 * GET /api/operator/overview - 5 summary cards + 3 real MongoDB aggregation charts
 */
router.get("/overview", async (req, res) => {
  try {
    const operatorId = req.user!.id;

    const [
      totalAssignedRequests,
      newAssignedRequests,
      scheduledPickups,
      collectedRequests,
      completedRequests,
      weightAgg,
      statusDistribution,
      categoryDistribution,
      monthlyCollections,
    ] = await Promise.all([
      CollectionRequest.countDocuments({ operatorId }),
      CollectionRequest.countDocuments({ operatorId, requestStatus: "APPROVED" }),
      CollectionRequest.countDocuments({ operatorId, requestStatus: "SCHEDULED" }),
      CollectionRequest.countDocuments({ operatorId, requestStatus: "COLLECTED" }),
      CollectionRequest.countDocuments({ operatorId, requestStatus: "COMPLETED" }),
      CollectionRequest.aggregate([
        { $match: { operatorId } },
        { $unwind: "$items" },
        {
          $group: {
            _id: null,
            totalCollectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          },
        },
      ]),
      CollectionRequest.aggregate([
        { $match: { operatorId } },
        { $group: { _id: "$requestStatus", count: { $sum: 1 } } },
      ]),
      CollectionRequest.aggregate([
        { $match: { operatorId } },
        { $unwind: "$items" },
        {
          $group: {
            _id: "$items.categoryName",
            weightKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          },
        },
        { $match: { weightKg: { $gt: 0 } } },
        { $sort: { weightKg: -1 } },
      ]),
      CollectionRequest.aggregate([
        {
          $match: {
            operatorId,
            "collectionInfo.collectedAt": { $exists: true, $ne: null },
          },
        },
        { $unwind: "$items" },
        {
          $group: {
            _id: {
              $dateToString: { format: "%Y-%m", date: "$collectionInfo.collectedAt" },
            },
            collectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    res.json({
      success: true,
      summary: {
        totalAssignedRequests,
        newAssignedRequests,
        scheduledPickups,
        collectedRequests,
        completedRequests,
        totalWasteCollectedKg: Number((weightAgg[0]?.totalCollectedKg || 0).toFixed(2)),
      },
      charts: {
        statusDistribution: statusDistribution.map((s) => ({
          status: String(s._id),
          count: s.count,
        })),
        categoryDistribution: categoryDistribution.map((c) => ({
          category: String(c._id),
          weightKg: Number(c.weightKg.toFixed(2)),
        })),
        monthlyCollections: monthlyCollections.map((m) => ({
          month: String(m._id),
          collectedKg: Number(m.collectedKg.toFixed(2)),
        })),
      },
    });
  } catch (error) {
    console.error("Error loading operator overview:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load operator dashboard overview.",
    });
  }
});

/**
 * GET /api/operator/recycling-centers - Active recycling centers for operator selection
 */
router.get("/recycling-centers", async (_req, res) => {
  try {
    const centers = await RecyclingCenter.find({ isActive: true })
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, centers });
  } catch (error) {
    console.error("Error fetching active recycling centers:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load recycling centers.",
    });
  }
});

/**
 * GET /api/operator/requests - List only requests assigned to logged-in operator
 */
router.get("/requests", async (req, res) => {
  try {
    const operatorId = req.user!.id;
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const requestStatus =
      typeof req.query.requestStatus === "string" ? req.query.requestStatus.trim() : "";
    const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom.trim() : "";
    const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo.trim() : "";
    const sortOrder = req.query.sort === "asc" ? 1 : -1;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = { operatorId };
    if (search) {
      filter.$or = [
        { requestNumber: { $regex: search, $options: "i" } },
        { "customerSnapshot.name": { $regex: search, $options: "i" } },
        { "pickupInfo.address": { $regex: search, $options: "i" } },
      ];
    }
    if (requestStatus) {
      filter.requestStatus = requestStatus;
    }
    if (dateFrom || dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (dateFrom) {
        const d = new Date(dateFrom);
        if (!Number.isNaN(d.getTime())) dateFilter.$gte = d;
      }
      if (dateTo) {
        const d = new Date(dateTo);
        if (!Number.isNaN(d.getTime())) {
          d.setHours(23, 59, 59, 999);
          dateFilter.$lte = d;
        }
      }
      if (Object.keys(dateFilter).length > 0) {
        filter["pickupInfo.preferredDate"] = dateFilter;
      }
    }

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter)
        .sort({ createdAt: sortOrder })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      CollectionRequest.countDocuments(filter),
    ]);

    res.json({
      success: true,
      requests,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listing operator requests:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch assigned requests.",
    });
  }
});

/**
 * GET /api/operator/requests/:id - Get single assigned request (ownership enforced)
 */
router.get("/requests/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      operatorId: req.user!.id,
    }).lean();

    if (!request) {
      res.status(404).json({
        success: false,
        message: "Assigned collection request not found.",
      });
      return;
    }

    res.json({ success: true, request });
  } catch (error) {
    console.error("Error fetching operator request detail:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load request details.",
    });
  }
});

/**
 * PATCH /api/operator/requests/:id/schedule - Confirm pickup schedule (APPROVED -> SCHEDULED)
 */
router.patch("/requests/:id/schedule", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = scheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid schedule data.",
      });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      operatorId: req.user!.id,
    });
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Assigned collection request not found.",
      });
      return;
    }

    if (request.requestStatus !== "APPROVED") {
      res.status(400).json({
        success: false,
        message: `Only APPROVED requests can be scheduled (current: ${request.requestStatus}).`,
      });
      return;
    }

    const confirmedDate = new Date(parsed.data.confirmedDate);
    if (Number.isNaN(confirmedDate.getTime())) {
      res.status(400).json({ success: false, message: "Invalid confirmed date." });
      return;
    }

    request.scheduleInfo = {
      confirmedDate,
      confirmedTimeSlot: parsed.data.confirmedTimeSlot,
      scheduledAt: new Date(),
    };
    request.requestStatus = "SCHEDULED";
    request.statusHistory.push({
      status: "SCHEDULED",
      changedBy: req.user!.id,
      changedByRole: "OPERATOR",
      note: `Pickup scheduled for ${confirmedDate.toLocaleDateString()} (${parsed.data.confirmedTimeSlot})`,
      timestamp: new Date(),
    });

    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Pickup Scheduled",
      message: `Your pickup for ${request.requestNumber} is scheduled for ${confirmedDate.toLocaleDateString()} (${parsed.data.confirmedTimeSlot}).`,
      type: "SCHEDULED",
      relatedRequestId: request._id,
    });

    res.json({
      success: true,
      message: "Pickup schedule confirmed.",
      request,
    });
  } catch (error) {
    console.error("Error scheduling pickup:", error);
    res.status(500).json({ success: false, message: "Failed to confirm pickup schedule." });
  }
});

/**
 * PATCH /api/operator/requests/:id/collect
 * Records actual collected weights -> COLLECTED -> backend calculates Final Fee -> AWAITING_PAYMENT
 */
router.patch("/requests/:id/collect", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = collectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid collection data.",
      });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      operatorId: req.user!.id,
    });
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Assigned collection request not found.",
      });
      return;
    }

    if (request.requestStatus !== "SCHEDULED") {
      res.status(400).json({
        success: false,
        message: `Only SCHEDULED requests can be collected (current: ${request.requestStatus}).`,
      });
      return;
    }

    const weightMap = new Map(
      parsed.data.items.map((i) => [i.categoryId, i.actualWeightKg])
    );

    let finalFee = 0;
    for (const item of request.items) {
      const catId = item.categoryId.toString();
      const actualWeight = weightMap.get(catId);
      if (actualWeight === undefined || actualWeight <= 0) {
        res.status(400).json({
          success: false,
          message: `Positive actual weight is required for ${item.categoryName}.`,
        });
        return;
      }
      item.actualWeightKg = actualWeight;
      finalFee += actualWeight * item.unitPricePerKg;
    }

    finalFee = Number(finalFee.toFixed(2));
    const collectedAt = parsed.data.collectedAt
      ? new Date(parsed.data.collectedAt)
      : new Date();

    if (Number.isNaN(collectedAt.getTime())) {
      res.status(400).json({ success: false, message: "Invalid collection date/time." });
      return;
    }

    request.collectionInfo = {
      proofImage: parsed.data.proofImage || "",
      notes: parsed.data.notes?.trim() || "",
      collectedAt,
    };
    request.finalFee = finalFee;
    request.paymentStatus = "UNPAID";

    // Transition: SCHEDULED -> COLLECTED -> AWAITING_PAYMENT
    request.statusHistory.push({
      status: "COLLECTED",
      changedBy: req.user!.id,
      changedByRole: "OPERATOR",
      note: parsed.data.notes?.trim() || "Waste collected and weighed by operator",
      timestamp: collectedAt,
    });
    request.requestStatus = "AWAITING_PAYMENT";
    request.statusHistory.push({
      status: "AWAITING_PAYMENT",
      changedBy: "SYSTEM",
      changedByRole: "SYSTEM",
      note: `Final collection fee calculated: $${finalFee.toFixed(2)}`,
      timestamp: new Date(),
    });

    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Waste Collected — Payment Ready",
      message: `Your waste for ${request.requestNumber} has been collected. Final fee: $${finalFee.toFixed(2)}. Please complete payment.`,
      type: "AWAITING_PAYMENT",
      relatedRequestId: request._id,
    });

    res.json({
      success: true,
      message: "Waste collection recorded and final fee calculated.",
      request,
    });
  } catch (error) {
    console.error("Error recording waste collection:", error);
    res.status(500).json({
      success: false,
      message: "Failed to record waste collection.",
    });
  }
});

/**
 * GET /api/operator/recycling - List PAID & COMPLETED requests for sorting & history
 */
router.get("/recycling", async (req, res) => {
  try {
    const requests = await CollectionRequest.find({
      operatorId: req.user!.id,
      requestStatus: { $in: ["PAID", "COMPLETED"] },
    })
      .sort({ updatedAt: -1 })
      .lean();

    res.json({ success: true, requests });
  } catch (error) {
    console.error("Error fetching recycling queue:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load recycling records.",
    });
  }
});

/**
 * PATCH /api/operator/requests/:id/recycle - Record recyclable & non-recyclable quantities
 */
router.patch("/requests/:id/recycle", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = recycleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid recycling data.",
      });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      operatorId: req.user!.id,
    });
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Assigned collection request not found.",
      });
      return;
    }

    if (request.paymentStatus !== "PAID" || request.requestStatus !== "PAID") {
      res.status(400).json({
        success: false,
        message: "Waste processing is only allowed after payment is verified (PAID).",
      });
      return;
    }

    // Validate any referenced recycling centers are active
    const centerIds = [
      ...new Set(
        parsed.data.items
          .map((i) => i.recyclingCenterId)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    for (const cid of centerIds) {
      if (!Types.ObjectId.isValid(cid)) {
        res.status(400).json({ success: false, message: "Invalid recycling center ID." });
        return;
      }
    }
    const dbCenters =
      centerIds.length > 0
        ? await RecyclingCenter.find({
            _id: { $in: centerIds },
            isActive: true,
          }).lean<IRecyclingCenter[]>()
        : [];
    const centerMap = new Map(dbCenters.map((c) => [String(c._id), c]));

    const inputMap = new Map(parsed.data.items.map((i) => [i.categoryId, i]));

    for (const item of request.items) {
      const catId = item.categoryId.toString();
      const input = inputMap.get(catId);
      if (!input) continue;

      const actual = item.actualWeightKg ?? 0;
      const sum = Number(
        (input.recyclableWeightKg + input.nonRecyclableWeightKg).toFixed(4)
      );
      if (Math.abs(sum - actual) > 0.001) {
        res.status(400).json({
          success: false,
          message: `${item.categoryName}: Recyclable (${input.recyclableWeightKg} kg) + Non-Recyclable (${input.nonRecyclableWeightKg} kg) must equal Actual Collected Weight (${actual} kg).`,
        });
        return;
      }

      let centerObj: IRecyclingCenter | undefined;
      if (input.recyclingCenterId) {
        centerObj = centerMap.get(input.recyclingCenterId);
        if (!centerObj) {
          res.status(400).json({
            success: false,
            message: `Selected recycling center for ${item.categoryName} is inactive or invalid.`,
          });
          return;
        }
      }

      item.recyclableWeightKg = input.recyclableWeightKg;
      item.nonRecyclableWeightKg = input.nonRecyclableWeightKg;
      item.recyclingCenterId = centerObj
        ? (centerObj._id as Types.ObjectId)
        : undefined;
      item.recyclingCenterName = centerObj ? centerObj.name : undefined;
      item.processingNotes = input.processingNotes?.trim() || "";
      item.processedAt = input.processedAt ? new Date(input.processedAt) : new Date();
      item.processingStatus = "PROCESSED";
    }

    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Waste Sorting Updated",
      message: `Sorting & recycling weights were recorded for request ${request.requestNumber}.`,
      type: "RECYCLING",
      relatedRequestId: request._id,
    });

    res.json({
      success: true,
      message: "Recycling processing details saved.",
      request,
    });
  } catch (error) {
    console.error("Error saving recycling details:", error);
    res.status(500).json({
      success: false,
      message: "Failed to save recycling details.",
    });
  }
});

/**
 * PATCH /api/operator/requests/:id/complete - Mark request COMPLETED after all items PROCESSED
 */
router.patch("/requests/:id/complete", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      operatorId: req.user!.id,
    });
    if (!request) {
      res.status(404).json({
        success: false,
        message: "Assigned collection request not found.",
      });
      return;
    }

    if (request.paymentStatus !== "PAID" || request.requestStatus !== "PAID") {
      res.status(400).json({
        success: false,
        message: "Request must be PAID before it can be completed.",
      });
      return;
    }

    const allProcessed = request.items.every(
      (item: {
        processingStatus?: string;
        recyclableWeightKg?: number;
        nonRecyclableWeightKg?: number;
      }) =>
        item.processingStatus === "PROCESSED" &&
        item.recyclableWeightKg !== undefined &&
        item.nonRecyclableWeightKg !== undefined
    );

    if (!allProcessed) {
      res.status(400).json({
        success: false,
        message:
          "All waste categories must have saved processing records (PROCESSED) before completing the request.",
      });
      return;
    }

    request.requestStatus = "COMPLETED";
    request.statusHistory.push({
      status: "COMPLETED",
      changedBy: req.user!.id,
      changedByRole: "OPERATOR",
      note: "All collected waste processed and request completed",
      timestamp: new Date(),
    });

    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Collection & Recycling Completed",
      message: `Request ${request.requestNumber} is now COMPLETED. View your recycling summary in your dashboard.`,
      type: "COMPLETED",
      relatedRequestId: request._id,
    });

    res.json({
      success: true,
      message: "Collection request marked as COMPLETED.",
      request,
    });
  } catch (error) {
    console.error("Error completing request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to complete request.",
    });
  }
});

export default router;
