import { Router } from "express";
import { Types } from "mongoose";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";
import { WasteCategory, type IWasteCategory } from "../models/WasteCategory.js";
import { ServiceArea, type IServiceArea } from "../models/ServiceArea.js";
import { CollectionRequest } from "../models/CollectionRequest.js";
import { Payment } from "../models/Payment.js";
import { mongoDb } from "../config/db.js";
import { notifyAllAdmins } from "../services/notification.service.js";

const router = Router();

router.use(verifyJwt, requireRole("CUSTOMER"));

const createRequestSchema = z.object({
  items: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        estimatedWeightKg: z.number().positive("Weight must be greater than 0"),
        description: z.string().max(500).optional(),
        wasteImage: z.string().url().optional().or(z.literal("")),
      })
    )
    .min(1, "Select at least one waste category"),
  address: z.string().trim().min(5, "Pickup address is required"),
  areaId: z.string().min(1, "Service area is required"),
  preferredDate: z.string().min(1, "Preferred pickup date is required"),
  preferredTimeSlot: z.string().trim().min(1, "Preferred time slot is required"),
  instructions: z.string().max(500).optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  phone: z.string().trim().min(7, "Valid phone number is required").max(30),
  image: z.string().url().optional().or(z.literal("")),
});

function generateRequestNumber(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `REQ-${y}${m}${d}-${rand}`;
}

/**
 * GET /api/customer/overview - Customer dashboard summary & recent requests
 */
router.get("/overview", async (req, res) => {
  try {
    const customerId = req.user!.id;

    const [
      totalRequests,
      pendingRequests,
      scheduledPickups,
      completedRequests,
      statusGroups,
      collectedAgg,
      paymentAgg,
      recentRequests,
    ] = await Promise.all([
      CollectionRequest.countDocuments({ customerId }),
      CollectionRequest.countDocuments({ customerId, requestStatus: "REQUESTED" }),
      CollectionRequest.countDocuments({ customerId, requestStatus: "SCHEDULED" }),
      CollectionRequest.countDocuments({ customerId, requestStatus: "COMPLETED" }),
      CollectionRequest.aggregate([
        { $match: { customerId } },
        { $group: { _id: "$requestStatus", count: { $sum: 1 } } },
      ]),
      CollectionRequest.aggregate([
        { $match: { customerId } },
        { $unwind: "$items" },
        {
          $group: {
            _id: null,
            totalCollectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          },
        },
      ]),
      Payment.aggregate([
        { $match: { customerId, status: "PAID" } },
        { $group: { _id: null, totalPaid: { $sum: "$amount" } } },
      ]),
      CollectionRequest.find({ customerId })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

    const statusOverview: Record<string, number> = {};
    for (const g of statusGroups) {
      statusOverview[g._id] = g.count;
    }

    res.json({
      success: true,
      summary: {
        totalRequests,
        pendingRequests,
        scheduledPickups,
        completedRequests,
        totalWasteCollectedKg: Number(
          (collectedAgg[0]?.totalCollectedKg || 0).toFixed(2)
        ),
        totalPayments: paymentAgg[0]?.totalPaid || 0,
      },
      statusOverview,
      recentRequests,
    });
  } catch (error) {
    console.error("Error loading customer overview:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load dashboard overview.",
    });
  }
});

/**
 * POST /api/customer/requests - Create a new waste collection request
 */
router.post("/requests", async (req, res) => {
  try {
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid request data.",
        errors: parsed.error.flatten(),
      });
      return;
    }

    const { items, address, areaId, preferredDate, preferredTimeSlot, instructions } =
      parsed.data;

    // Validate preferred date is today or in the future
    const parsedDate = new Date(preferredDate);
    if (Number.isNaN(parsedDate.getTime())) {
      res.status(400).json({ success: false, message: "Invalid pickup date." });
      return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const selectedDay = new Date(parsedDate);
    selectedDay.setHours(0, 0, 0, 0);
    if (selectedDay < today) {
      res.status(400).json({
        success: false,
        message: "Preferred pickup date cannot be in the past.",
      });
      return;
    }

    // Validate active service area
    if (!Types.ObjectId.isValid(areaId)) {
      res.status(400).json({ success: false, message: "Invalid service area." });
      return;
    }
    const area = await ServiceArea.findOne({ _id: areaId, isActive: true }).lean<IServiceArea | null>();
    if (!area) {
      res.status(400).json({
        success: false,
        message: "Selected service area is unavailable.",
      });
      return;
    }

    // Validate all selected categories are active and snapshot pricing
    const categoryIds = items.map((i) => i.categoryId);
    if (categoryIds.some((id) => !Types.ObjectId.isValid(id))) {
      res.status(400).json({ success: false, message: "Invalid waste category ID." });
      return;
    }
    const uniqueCatIds = [...new Set(categoryIds)];
    const dbCategories = await WasteCategory.find({
      _id: { $in: uniqueCatIds },
      isActive: true,
    }).lean<IWasteCategory[]>();

    const categoryMap = new Map(
      dbCategories.map((c) => [String(c._id), c])
    );

    let estimatedFee = 0;
    const requestItems = [];
    for (const item of items) {
      const cat = categoryMap.get(item.categoryId);
      if (!cat) {
        res.status(400).json({
          success: false,
          message: "One or more selected waste categories are inactive or invalid.",
        });
        return;
      }
      const lineFee = Number((item.estimatedWeightKg * cat.pricePerKg).toFixed(2));
      estimatedFee += lineFee;
      requestItems.push({
        categoryId: cat._id,
        categoryName: cat.name,
        unitPricePerKg: cat.pricePerKg,
        estimatedWeightKg: item.estimatedWeightKg,
        description: item.description?.trim() || "",
        wasteImage: item.wasteImage || "",
        processingStatus: "PENDING" as const,
      });
    }

    estimatedFee = Number(estimatedFee.toFixed(2));

    const created = await CollectionRequest.create({
      requestNumber: generateRequestNumber(),
      customerId: req.user!.id,
      customerSnapshot: {
        name: req.user!.name,
        email: req.user!.email,
        phone: req.user!.phone || "",
      },
      items: requestItems,
      pickupInfo: {
        address,
        areaId: area._id,
        areaName: area.name,
        cityOrDistrict: area.cityOrDistrict,
        preferredDate: parsedDate,
        preferredTimeSlot,
        instructions: instructions?.trim() || "",
      },
      estimatedFee,
      requestStatus: "REQUESTED",
      paymentStatus: "UNPAID",
      statusHistory: [
        {
          status: "REQUESTED",
          changedBy: req.user!.id,
          changedByRole: "CUSTOMER",
          note: "Collection request submitted by customer",
          timestamp: new Date(),
        },
      ],
    });

    await notifyAllAdmins(
      "New Collection Request",
      `${req.user!.name} submitted request ${created.requestNumber}.`,
      created._id
    );

    res.status(201).json({
      success: true,
      message: "Collection request submitted successfully.",
      request: created,
    });
  } catch (error) {
    console.error("Error creating collection request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to submit collection request.",
    });
  }
});

/**
 * GET /api/customer/requests - List customer's own requests with search/filter/sort/pagination
 */
router.get("/requests", async (req, res) => {
  try {
    const customerId = req.user!.id;
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const requestStatus =
      typeof req.query.requestStatus === "string" ? req.query.requestStatus.trim() : "";
    const paymentStatus =
      typeof req.query.paymentStatus === "string" ? req.query.paymentStatus.trim() : "";
    const sortOrder = req.query.sort === "asc" ? 1 : -1;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = { customerId };
    if (search) {
      filter.$or = [
        { requestNumber: { $regex: search, $options: "i" } },
        { "pickupInfo.address": { $regex: search, $options: "i" } },
        { "pickupInfo.areaName": { $regex: search, $options: "i" } },
      ];
    }
    if (requestStatus) {
      filter.requestStatus = requestStatus;
    }
    if (paymentStatus) {
      filter.paymentStatus = paymentStatus;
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
    console.error("Error listing customer requests:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch collection requests.",
    });
  }
});

/**
 * GET /api/customer/requests/:id - Get single request (ownership enforced)
 */
router.get("/requests/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      customerId: req.user!.id,
    }).lean();

    if (!request) {
      res.status(404).json({
        success: false,
        message: "Collection request not found.",
      });
      return;
    }

    res.json({ success: true, request });
  } catch (error) {
    console.error("Error fetching request details:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load request details.",
    });
  }
});

/**
 * PATCH /api/customer/requests/:id/cancel - Cancel request if REQUESTED, APPROVED, or SCHEDULED
 */
router.patch("/requests/:id/cancel", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findOne({
      _id: req.params.id,
      customerId: req.user!.id,
    });

    if (!request) {
      res.status(404).json({
        success: false,
        message: "Collection request not found.",
      });
      return;
    }

    const cancellableStatuses = new Set(["REQUESTED", "APPROVED", "SCHEDULED"]);
    if (!cancellableStatuses.has(request.requestStatus)) {
      res.status(400).json({
        success: false,
        message: `Requests with status ${request.requestStatus} cannot be cancelled.`,
      });
      return;
    }

    const reason =
      typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

    request.requestStatus = "CANCELLED";
    if (reason) {
      request.cancellationReason = reason;
    }
    request.statusHistory.push({
      status: "CANCELLED",
      changedBy: req.user!.id,
      changedByRole: "CUSTOMER",
      note: reason || "Cancelled by customer",
      timestamp: new Date(),
    });

    await request.save();

    res.json({
      success: true,
      message: "Collection request cancelled.",
      request,
    });
  } catch (error) {
    console.error("Error cancelling request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to cancel collection request.",
    });
  }
});

/**
 * GET /api/customer/payments - List customer's payment records
 */
router.get("/payments", async (req, res) => {
  try {
    const payments = await Payment.find({ customerId: req.user!.id })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, payments });
  } catch (error) {
    console.error("Error fetching customer payments:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch payment history.",
    });
  }
});

/**
 * GET /api/customer/profile - View customer profile
 */
router.get("/profile", (req, res) => {
  res.json({
    success: true,
    profile: req.user,
  });
});

/**
 * PATCH /api/customer/profile - Update permitted customer profile fields only
 */
router.patch("/profile", async (req, res) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid profile data.",
      });
      return;
    }

    const { name, phone, image } = parsed.data;
    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(req.user!.id)
      ? { _id: new ObjectId(req.user!.id) }
      : { id: req.user!.id };

    const updateFields: Record<string, unknown> = {
      name,
      phone,
      updatedAt: new Date(),
    };
    if (image !== undefined) {
      updateFields.image = image || null;
    }

    await userCollection.updateOne(filter, { $set: updateFields });
    const updatedUser = await userCollection.findOne(filter);

    res.json({
      success: true,
      message: "Profile updated successfully.",
      profile: {
        id: updatedUser?._id.toString() || req.user!.id,
        name: updatedUser?.name || name,
        email: updatedUser?.email || req.user!.email,
        phone: updatedUser?.phone || phone,
        image: updatedUser?.image ?? null,
        role: req.user!.role,
      },
    });
  } catch (error) {
    console.error("Error updating profile:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update profile.",
    });
  }
});

export default router;
