import { Router } from "express";
import { Types } from "mongoose";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";
import { CollectionRequest } from "../models/CollectionRequest.js";
import { Payment } from "../models/Payment.js";
import { mongoDb } from "../config/db.js";
import { createNotification } from "../services/notification.service.js";
import { getAdminAnalytics } from "../services/adminAnalytics.service.js";

const router = Router();

router.use(verifyJwt, requireRole("ADMIN"));

/**
 * GET /api/admin/analytics - Admin Dashboard summary cards, 5 charts & 7 pipelines
 */
router.get("/analytics", async (req, res) => {
  try {
    const monthsParam = Number(req.query.months);
    const months =
      !Number.isNaN(monthsParam) && monthsParam > 0 ? monthsParam : undefined;
    const analytics = await getAdminAnalytics({ months });
    res.json({ success: true, ...analytics });
  } catch (error) {
    console.error("Error computing admin analytics:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load admin analytics.",
    });
  }
});

const assignOperatorSchema = z.object({
  operatorId: z.string().min(1, "Operator selection is required"),
  note: z.string().max(300).optional(),
});

const rejectRequestSchema = z.object({
  rejectionReason: z
    .string()
    .trim()
    .min(3, "Rejection reason is required (minimum 3 characters)")
    .max(500),
});

async function findActiveOperator(operatorId: string) {
  const userCollection = mongoDb.collection("user");
  const filter = ObjectId.isValid(operatorId)
    ? {
        $or: [{ _id: new ObjectId(operatorId) }, { id: operatorId }],
        role: "OPERATOR",
        isActive: { $ne: false },
      }
    : { id: operatorId, role: "OPERATOR", isActive: { $ne: false } };

  return userCollection.findOne(filter);
}

/**
 * GET /api/admin/operators/active - List active operators for assignment
 */
router.get("/operators/active", async (_req, res) => {
  try {
    const operators = await mongoDb
      .collection("user")
      .find({ role: "OPERATOR", isActive: { $ne: false } })
      .project({ _id: 1, name: 1, email: 1, phone: 1 })
      .sort({ name: 1 })
      .toArray();

    res.json({
      success: true,
      operators: operators.map((op) => ({
        id: op._id.toString(),
        name: String(op.name),
        email: String(op.email),
        phone: typeof op.phone === "string" ? op.phone : "",
      })),
    });
  } catch (error) {
    console.error("Error fetching active operators:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load active operators.",
    });
  }
});

/**
 * GET /api/admin/requests - List all requests with search, filters, sort, pagination
 */
router.get("/requests", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const customer = typeof req.query.customer === "string" ? req.query.customer.trim() : "";
    const requestStatus =
      typeof req.query.requestStatus === "string" ? req.query.requestStatus.trim() : "";
    const paymentStatus =
      typeof req.query.paymentStatus === "string" ? req.query.paymentStatus.trim() : "";
    const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom.trim() : "";
    const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo.trim() : "";
    const sortOrder = req.query.sort === "asc" ? 1 : -1;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = {};

    if (search) {
      filter.$or = [
        { requestNumber: { $regex: search, $options: "i" } },
        { "customerSnapshot.name": { $regex: search, $options: "i" } },
        { "customerSnapshot.email": { $regex: search, $options: "i" } },
      ];
    }
    if (customer) {
      filter.$or = [
        { "customerSnapshot.name": { $regex: customer, $options: "i" } },
        { "customerSnapshot.email": { $regex: customer, $options: "i" } },
      ];
    }
    if (requestStatus) {
      filter.requestStatus = requestStatus;
    }
    if (paymentStatus) {
      filter.paymentStatus = paymentStatus;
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
        filter.createdAt = dateFilter;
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
    console.error("Error fetching admin requests:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch collection requests.",
    });
  }
});

/**
 * GET /api/admin/requests/:id - View full request details
 */
router.get("/requests/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }
    const request = await CollectionRequest.findById(req.params.id).lean();
    if (!request) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }
    res.json({ success: true, request });
  } catch (error) {
    console.error("Error fetching admin request detail:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load request details.",
    });
  }
});

/**
 * PATCH /api/admin/requests/:id/approve - Approve REQUESTED request and assign active operator
 */
router.patch("/requests/:id/approve", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = assignOperatorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Operator is required.",
      });
      return;
    }

    const request = await CollectionRequest.findById(req.params.id);
    if (!request) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }

    if (request.requestStatus !== "REQUESTED") {
      res.status(400).json({
        success: false,
        message: `Only REQUESTED requests can be approved (current: ${request.requestStatus}).`,
      });
      return;
    }

    const operator = await findActiveOperator(parsed.data.operatorId);
    if (!operator) {
      res.status(400).json({
        success: false,
        message: "Selected operator is invalid or inactive.",
      });
      return;
    }

    const operatorIdStr = operator._id.toString();
    request.operatorId = operatorIdStr;
    request.operatorSnapshot = {
      name: String(operator.name),
      email: String(operator.email),
      phone: typeof operator.phone === "string" ? operator.phone : "",
    };
    request.requestStatus = "APPROVED";
    request.statusHistory.push({
      status: "APPROVED",
      changedBy: req.user!.id,
      changedByRole: "ADMIN",
      note:
        parsed.data.note?.trim() ||
        `Approved and assigned to ${String(operator.name)}`,
      timestamp: new Date(),
    });

    await request.save();

    await Promise.all([
      createNotification({
        userId: request.customerId,
        title: "Request Approved",
        message: `Your request ${request.requestNumber} has been approved and assigned to ${String(operator.name)}.`,
        type: "APPROVED",
        relatedRequestId: request._id,
      }),
      createNotification({
        userId: operatorIdStr,
        title: "New Pickup Assignment",
        message: `You have been assigned to collection request ${request.requestNumber}.`,
        type: "ASSIGNED",
        relatedRequestId: request._id,
      }),
    ]);

    res.json({
      success: true,
      message: "Request approved and operator assigned.",
      request,
    });
  } catch (error) {
    console.error("Error approving request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to approve request.",
    });
  }
});

/**
 * PATCH /api/admin/requests/:id/reassign - Reassign operator before collection starts
 */
router.patch("/requests/:id/reassign", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = assignOperatorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Operator is required.",
      });
      return;
    }

    const request = await CollectionRequest.findById(req.params.id);
    if (!request) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }

    if (!["APPROVED", "SCHEDULED"].includes(request.requestStatus)) {
      res.status(400).json({
        success: false,
        message: `Operator can only be reassigned before collection starts (current: ${request.requestStatus}).`,
      });
      return;
    }

    const operator = await findActiveOperator(parsed.data.operatorId);
    if (!operator) {
      res.status(400).json({
        success: false,
        message: "Selected operator is invalid or inactive.",
      });
      return;
    }

    const operatorIdStr = operator._id.toString();
    request.operatorId = operatorIdStr;
    request.operatorSnapshot = {
      name: String(operator.name),
      email: String(operator.email),
      phone: typeof operator.phone === "string" ? operator.phone : "",
    };
    request.statusHistory.push({
      status: request.requestStatus,
      changedBy: req.user!.id,
      changedByRole: "ADMIN",
      note:
        parsed.data.note?.trim() ||
        `Operator reassigned to ${String(operator.name)}`,
      timestamp: new Date(),
    });

    await request.save();

    await Promise.all([
      createNotification({
        userId: request.customerId,
        title: "Operator Reassigned",
        message: `Operator for request ${request.requestNumber} has been updated to ${String(operator.name)}.`,
        type: "REASSIGNED",
        relatedRequestId: request._id,
      }),
      createNotification({
        userId: operatorIdStr,
        title: "Pickup Assignment",
        message: `You have been assigned to collection request ${request.requestNumber}.`,
        type: "ASSIGNED",
        relatedRequestId: request._id,
      }),
    ]);

    res.json({
      success: true,
      message: "Operator reassigned successfully.",
      request,
    });
  } catch (error) {
    console.error("Error reassigning operator:", error);
    res.status(500).json({
      success: false,
      message: "Failed to reassign operator.",
    });
  }
});

/**
 * PATCH /api/admin/requests/:id/reject - Reject REQUESTED request with mandatory reason
 */
router.patch("/requests/:id/reject", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const parsed = rejectRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Rejection reason is required.",
      });
      return;
    }

    const request = await CollectionRequest.findById(req.params.id);
    if (!request) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }

    if (request.requestStatus !== "REQUESTED") {
      res.status(400).json({
        success: false,
        message: `Only REQUESTED requests can be rejected (current: ${request.requestStatus}).`,
      });
      return;
    }

    request.requestStatus = "REJECTED";
    request.rejectionReason = parsed.data.rejectionReason;
    request.statusHistory.push({
      status: "REJECTED",
      changedBy: req.user!.id,
      changedByRole: "ADMIN",
      note: parsed.data.rejectionReason,
      timestamp: new Date(),
    });

    await request.save();

    await createNotification({
      userId: request.customerId,
      title: "Request Rejected",
      message: `Your request ${request.requestNumber} was rejected: ${parsed.data.rejectionReason}`,
      type: "REJECTED",
      relatedRequestId: request._id,
    });

    res.json({
      success: true,
      message: "Request rejected.",
      request,
    });
  } catch (error) {
    console.error("Error rejecting request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to reject request.",
    });
  }
});

/**
 * DELETE /api/admin/requests/:id - Delete only if no collection or payment records exist
 */
router.delete("/requests/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const request = await CollectionRequest.findById(req.params.id);
    if (!request) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }

    const hasCollectionData =
      Boolean(request.collectionInfo?.collectedAt) ||
      ["COLLECTED", "AWAITING_PAYMENT", "PAID", "COMPLETED"].includes(
        request.requestStatus
      ) ||
      request.items.some(
        (item: { actualWeightKg?: number }) => item.actualWeightKg !== undefined
      );

    const paymentCount = await Payment.countDocuments({ requestId: request._id });
    const hasPaymentData = paymentCount > 0 || request.paymentStatus === "PAID";

    if (hasCollectionData || hasPaymentData) {
      res.status(400).json({
        success: false,
        message:
          "Cannot delete a request that has collection or payment records.",
      });
      return;
    }

    await CollectionRequest.deleteOne({ _id: request._id });
    res.json({
      success: true,
      message: "Collection request deleted.",
    });
  } catch (error) {
    console.error("Error deleting request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete collection request.",
    });
  }
});

export default router;
