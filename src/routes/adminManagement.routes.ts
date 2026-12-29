import { Router } from "express";
import { Types } from "mongoose";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { requireRole } from "../middleware/requireRole.js";
import { WasteCategory } from "../models/WasteCategory.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { RecyclingCenter } from "../models/RecyclingCenter.js";
import { CollectionRequest } from "../models/CollectionRequest.js";
import { mongoDb } from "../config/db.js";
import { auth } from "../config/auth.js";

const router = Router();
router.use(verifyJwt, requireRole("ADMIN"));

// ==================== WASTE CATEGORIES CRUD ====================

const categorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(80),
  description: z.string().trim().min(5, "Description is required").max(500),
  image: z.string().url("Valid category image URL is required"),
  examples: z.array(z.string().trim().min(1)).optional().default([]),
  pricePerKg: z.number().min(0, "Price per kg must be 0 or greater"),
  isActive: z.boolean().optional().default(true),
});

router.get("/categories", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = {};
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: "i" } },
        { description: { $regex: search, $options: "i" } },
      ];
    }
    if (status === "active") filter.isActive = true;
    if (status === "inactive") filter.isActive = false;

    const [categories, total] = await Promise.all([
      WasteCategory.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      WasteCategory.countDocuments(filter),
    ]);

    res.json({
      success: true,
      categories,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listing categories:", error);
    res.status(500).json({ success: false, message: "Failed to load categories." });
  }
});

router.post("/categories", async (req, res) => {
  try {
    const parsed = categorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid category data.",
      });
      return;
    }

    const existing = await WasteCategory.findOne({
      name: { $regex: `^${parsed.data.name}$`, $options: "i" },
    });
    if (existing) {
      res.status(409).json({
        success: false,
        message: "A waste category with this name already exists.",
      });
      return;
    }

    const category = await WasteCategory.create(parsed.data);
    res.status(201).json({
      success: true,
      message: "Waste category created successfully.",
      category,
    });
  } catch (error) {
    console.error("Error creating category:", error);
    res.status(500).json({ success: false, message: "Failed to create category." });
  }
});

router.patch("/categories/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid category ID." });
      return;
    }
    const parsed = categorySchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid category update data.",
      });
      return;
    }

    const updated = await WasteCategory.findByIdAndUpdate(
      req.params.id,
      { $set: parsed.data },
      { new: true, runValidators: true }
    );
    if (!updated) {
      res.status(404).json({ success: false, message: "Category not found." });
      return;
    }

    res.json({
      success: true,
      message: "Waste category updated.",
      category: updated,
    });
  } catch (error) {
    console.error("Error updating category:", error);
    res.status(500).json({ success: false, message: "Failed to update category." });
  }
});

router.patch("/categories/:id/toggle", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid category ID." });
      return;
    }
    const category = await WasteCategory.findById(req.params.id);
    if (!category) {
      res.status(404).json({ success: false, message: "Category not found." });
      return;
    }
    category.isActive = !category.isActive;
    await category.save();
    res.json({
      success: true,
      message: `Category ${category.isActive ? "activated" : "deactivated"}.`,
      category,
    });
  } catch (error) {
    console.error("Error toggling category:", error);
    res.status(500).json({ success: false, message: "Failed to toggle category status." });
  }
});

router.delete("/categories/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid category ID." });
      return;
    }
    const category = await WasteCategory.findById(req.params.id);
    if (!category) {
      res.status(404).json({ success: false, message: "Category not found." });
      return;
    }

    const usedInRequests = await CollectionRequest.countDocuments({
      "items.categoryId": category._id,
    });
    if (usedInRequests > 0) {
      category.isActive = false;
      await category.save();
      res.json({
        success: true,
        deactivatedOnly: true,
        message:
          "Category is used in existing collection records, so it was deactivated instead of deleted.",
        category,
      });
      return;
    }

    await WasteCategory.deleteOne({ _id: category._id });
    res.json({ success: true, message: "Waste category deleted." });
  } catch (error) {
    console.error("Error deleting category:", error);
    res.status(500).json({ success: false, message: "Failed to delete category." });
  }
});

// ==================== SERVICE AREAS CRUD ====================

const areaSchema = z.object({
  name: z.string().trim().min(2, "Area name is required").max(80),
  cityOrDistrict: z.string().trim().min(2, "City or district is required").max(80),
  description: z.string().trim().max(300).optional().default(""),
  isActive: z.boolean().optional().default(true),
});

router.get("/areas", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = {};
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: "i" } },
        { cityOrDistrict: { $regex: search, $options: "i" } },
      ];
    }
    if (status === "active") filter.isActive = true;
    if (status === "inactive") filter.isActive = false;

    const [areas, total] = await Promise.all([
      ServiceArea.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ServiceArea.countDocuments(filter),
    ]);

    res.json({
      success: true,
      areas,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listing areas:", error);
    res.status(500).json({ success: false, message: "Failed to load service areas." });
  }
});

router.post("/areas", async (req, res) => {
  try {
    const parsed = areaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid service area data.",
      });
      return;
    }

    const area = await ServiceArea.create(parsed.data);
    res.status(201).json({
      success: true,
      message: "Service area created successfully.",
      area,
    });
  } catch (error: unknown) {
    const code = (error as { code?: number })?.code;
    if (code === 11000) {
      res.status(409).json({
        success: false,
        message: "This service area already exists in the selected city/district.",
      });
      return;
    }
    console.error("Error creating area:", error);
    res.status(500).json({ success: false, message: "Failed to create service area." });
  }
});

router.patch("/areas/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid area ID." });
      return;
    }
    const parsed = areaSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid service area data.",
      });
      return;
    }

    const updated = await ServiceArea.findByIdAndUpdate(
      req.params.id,
      { $set: parsed.data },
      { new: true, runValidators: true }
    );
    if (!updated) {
      res.status(404).json({ success: false, message: "Service area not found." });
      return;
    }
    res.json({ success: true, message: "Service area updated.", area: updated });
  } catch (error) {
    console.error("Error updating area:", error);
    res.status(500).json({ success: false, message: "Failed to update service area." });
  }
});

router.patch("/areas/:id/toggle", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid area ID." });
      return;
    }
    const area = await ServiceArea.findById(req.params.id);
    if (!area) {
      res.status(404).json({ success: false, message: "Service area not found." });
      return;
    }
    area.isActive = !area.isActive;
    await area.save();
    res.json({
      success: true,
      message: `Service area ${area.isActive ? "activated" : "deactivated"}.`,
      area,
    });
  } catch (error) {
    console.error("Error toggling area:", error);
    res.status(500).json({ success: false, message: "Failed to toggle service area." });
  }
});

router.delete("/areas/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid area ID." });
      return;
    }
    const area = await ServiceArea.findById(req.params.id);
    if (!area) {
      res.status(404).json({ success: false, message: "Service area not found." });
      return;
    }

    const usedInRequests = await CollectionRequest.countDocuments({
      "pickupInfo.areaId": area._id,
    });
    if (usedInRequests > 0) {
      area.isActive = false;
      await area.save();
      res.json({
        success: true,
        deactivatedOnly: true,
        message:
          "Area is referenced by existing requests, so it was deactivated instead of deleted.",
        area,
      });
      return;
    }

    await ServiceArea.deleteOne({ _id: area._id });
    res.json({ success: true, message: "Service area deleted." });
  } catch (error) {
    console.error("Error deleting area:", error);
    res.status(500).json({ success: false, message: "Failed to delete service area." });
  }
});

// ==================== OPERATORS CRUD ====================

const createOperatorSchema = z.object({
  name: z.string().trim().min(2, "Full name is required").max(80),
  email: z.string().trim().email("Valid email address is required"),
  phone: z.string().trim().min(7, "Phone number is required").max(30),
  password: z.string().min(6, "Temporary password must be at least 6 characters"),
});

const updateOperatorSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().min(7).max(30).optional(),
  isActive: z.boolean().optional(),
});

router.get("/operators", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = { role: "OPERATOR" };
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { phone: { $regex: search, $options: "i" } },
      ];
    }
    if (status === "active") filter.isActive = { $ne: false };
    if (status === "inactive") filter.isActive = false;

    const userCollection = mongoDb.collection("user");
    const [operators, total] = await Promise.all([
      userCollection
        .find(filter)
        .project({ _id: 1, name: 1, email: 1, phone: 1, isActive: 1, image: 1, createdAt: 1 })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      userCollection.countDocuments(filter),
    ]);

    const operatorIds = operators.map((op) => op._id.toString());
    const statsAgg = await CollectionRequest.aggregate([
      { $match: { operatorId: { $in: operatorIds } } },
      {
        $group: {
          _id: "$operatorId",
          totalAssigned: { $sum: 1 },
          completedCount: {
            $sum: { $cond: [{ $eq: ["$requestStatus", "COMPLETED"] }, 1, 0] },
          },
        },
      },
    ]);

    const statsMap = new Map(
      statsAgg.map((s) => [String(s._id), s])
    );

    res.json({
      success: true,
      operators: operators.map((op) => {
        const id = op._id.toString();
        const st = statsMap.get(id);
        return {
          id,
          name: String(op.name),
          email: String(op.email),
          phone: typeof op.phone === "string" ? op.phone : "",
          image: typeof op.image === "string" ? op.image : null,
          isActive: op.isActive !== false,
          createdAt: op.createdAt,
          totalAssigned: st?.totalAssigned || 0,
          completedCount: st?.completedCount || 0,
        };
      }),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listing operators:", error);
    res.status(500).json({ success: false, message: "Failed to load operators." });
  }
});

router.get("/operators/:id", async (req, res) => {
  try {
    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(req.params.id)
      ? { _id: new ObjectId(req.params.id), role: "OPERATOR" }
      : { id: req.params.id, role: "OPERATOR" };

    const op = await userCollection.findOne(filter);
    if (!op) {
      res.status(404).json({ success: false, message: "Operator not found." });
      return;
    }

    const opId = op._id.toString();
    const assignedRequests = await CollectionRequest.find({ operatorId: opId })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    res.json({
      success: true,
      operator: {
        id: opId,
        name: String(op.name),
        email: String(op.email),
        phone: typeof op.phone === "string" ? op.phone : "",
        isActive: op.isActive !== false,
        createdAt: op.createdAt,
      },
      assignedRequests,
    });
  } catch (error) {
    console.error("Error fetching operator details:", error);
    res.status(500).json({ success: false, message: "Failed to load operator details." });
  }
});

router.post("/operators", async (req, res) => {
  try {
    const parsed = createOperatorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid operator data.",
      });
      return;
    }

    const { name, email, phone, password } = parsed.data;
    const userCollection = mongoDb.collection("user");
    const existing = await userCollection.findOne({ email: email.toLowerCase() });
    if (existing) {
      res.status(409).json({
        success: false,
        message: "An account with this email already exists.",
      });
      return;
    }

    await auth.api.signUpEmail({
      body: {
        name,
        email,
        password,
        phone,
      } as { name: string; email: string; password: string; phone: string },
    });

    await userCollection.updateOne(
      { email: email.toLowerCase() },
      { $set: { role: "OPERATOR", isActive: true, phone, emailVerified: true } }
    );

    const created = await userCollection.findOne({ email: email.toLowerCase() });
    res.status(201).json({
      success: true,
      message: "Operator account created successfully.",
      operator: {
        id: created?._id.toString(),
        name,
        email,
        phone,
        isActive: true,
      },
    });
  } catch (error) {
    console.error("Error creating operator:", error);
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : "Failed to create operator.",
    });
  }
});

router.patch("/operators/:id", async (req, res) => {
  try {
    const parsed = updateOperatorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid operator update data.",
      });
      return;
    }

    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(req.params.id)
      ? { _id: new ObjectId(req.params.id), role: "OPERATOR" }
      : { id: req.params.id, role: "OPERATOR" };

    const result = await userCollection.updateOne(filter, {
      $set: { ...parsed.data, updatedAt: new Date() },
    });
    if (result.matchedCount === 0) {
      res.status(404).json({ success: false, message: "Operator not found." });
      return;
    }

    res.json({ success: true, message: "Operator updated successfully." });
  } catch (error) {
    console.error("Error updating operator:", error);
    res.status(500).json({ success: false, message: "Failed to update operator." });
  }
});

router.patch("/operators/:id/toggle", async (req, res) => {
  try {
    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(req.params.id)
      ? { _id: new ObjectId(req.params.id), role: "OPERATOR" }
      : { id: req.params.id, role: "OPERATOR" };

    const op = await userCollection.findOne(filter);
    if (!op) {
      res.status(404).json({ success: false, message: "Operator not found." });
      return;
    }

    const nextActive = op.isActive === false;
    await userCollection.updateOne(filter, {
      $set: { isActive: nextActive, updatedAt: new Date() },
    });

    res.json({
      success: true,
      message: `Operator ${nextActive ? "activated" : "deactivated"}.`,
      isActive: nextActive,
    });
  } catch (error) {
    console.error("Error toggling operator:", error);
    res.status(500).json({ success: false, message: "Failed to toggle operator status." });
  }
});

router.delete("/operators/:id", async (req, res) => {
  try {
    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(req.params.id)
      ? { _id: new ObjectId(req.params.id), role: "OPERATOR" }
      : { id: req.params.id, role: "OPERATOR" };

    const op = await userCollection.findOne(filter);
    if (!op) {
      res.status(404).json({ success: false, message: "Operator not found." });
      return;
    }

    const opId = op._id.toString();
    const assignedCount = await CollectionRequest.countDocuments({ operatorId: opId });
    if (assignedCount > 0) {
      await userCollection.updateOne(filter, {
        $set: { isActive: false, updatedAt: new Date() },
      });
      res.json({
        success: true,
        deactivatedOnly: true,
        message:
          "Operator has existing collection records, so the account was deactivated instead of deleted.",
      });
      return;
    }

    await mongoDb.collection("account").deleteMany({ userId: op._id });
    await mongoDb.collection("session").deleteMany({ userId: op._id });
    await userCollection.deleteOne(filter);
    res.json({ success: true, message: "Operator account deleted." });
  } catch (error) {
    console.error("Error deleting operator:", error);
    res.status(500).json({ success: false, message: "Failed to delete operator." });
  }
});

// ==================== RECYCLING CENTERS CRUD ====================

const centerSchema = z.object({
  name: z.string().trim().min(2, "Center name is required").max(100),
  address: z.string().trim().min(5, "Address is required").max(250),
  cityOrDistrict: z.string().trim().min(2, "City or district is required").max(80),
  contactPhone: z.string().trim().min(7, "Contact phone is required").max(30),
  contactEmail: z.string().trim().email().optional().or(z.literal("")),
  acceptedMaterials: z.array(z.string().trim().min(1)).optional().default([]),
  isActive: z.boolean().optional().default(true),
});

router.get("/recycling-centers", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const filter: Record<string, unknown> = {};
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: "i" } },
        { cityOrDistrict: { $regex: search, $options: "i" } },
        { address: { $regex: search, $options: "i" } },
      ];
    }
    if (status === "active") filter.isActive = true;
    if (status === "inactive") filter.isActive = false;

    const [centers, total] = await Promise.all([
      RecyclingCenter.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      RecyclingCenter.countDocuments(filter),
    ]);

    res.json({
      success: true,
      centers,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listing recycling centers:", error);
    res.status(500).json({ success: false, message: "Failed to load recycling centers." });
  }
});

router.post("/recycling-centers", async (req, res) => {
  try {
    const parsed = centerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid recycling center data.",
      });
      return;
    }

    const center = await RecyclingCenter.create(parsed.data);
    res.status(201).json({
      success: true,
      message: "Recycling center created successfully.",
      center,
    });
  } catch (error: unknown) {
    const code = (error as { code?: number })?.code;
    if (code === 11000) {
      res.status(409).json({
        success: false,
        message: "A recycling center with this name already exists.",
      });
      return;
    }
    console.error("Error creating recycling center:", error);
    res.status(500).json({ success: false, message: "Failed to create recycling center." });
  }
});

router.patch("/recycling-centers/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid recycling center ID." });
      return;
    }
    const parsed = centerSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || "Invalid recycling center data.",
      });
      return;
    }

    const updated = await RecyclingCenter.findByIdAndUpdate(
      req.params.id,
      { $set: parsed.data },
      { new: true, runValidators: true }
    );
    if (!updated) {
      res.status(404).json({ success: false, message: "Recycling center not found." });
      return;
    }
    res.json({ success: true, message: "Recycling center updated.", center: updated });
  } catch (error) {
    console.error("Error updating recycling center:", error);
    res.status(500).json({ success: false, message: "Failed to update recycling center." });
  }
});

router.patch("/recycling-centers/:id/toggle", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid recycling center ID." });
      return;
    }
    const center = await RecyclingCenter.findById(req.params.id);
    if (!center) {
      res.status(404).json({ success: false, message: "Recycling center not found." });
      return;
    }
    center.isActive = !center.isActive;
    await center.save();
    res.json({
      success: true,
      message: `Recycling center ${center.isActive ? "activated" : "deactivated"}.`,
      center,
    });
  } catch (error) {
    console.error("Error toggling recycling center:", error);
    res.status(500).json({ success: false, message: "Failed to toggle recycling center." });
  }
});

router.delete("/recycling-centers/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid recycling center ID." });
      return;
    }
    const center = await RecyclingCenter.findById(req.params.id);
    if (!center) {
      res.status(404).json({ success: false, message: "Recycling center not found." });
      return;
    }

    const usedInRequests = await CollectionRequest.countDocuments({
      "items.recyclingCenterId": center._id,
    });
    if (usedInRequests > 0) {
      center.isActive = false;
      await center.save();
      res.json({
        success: true,
        deactivatedOnly: true,
        message:
          "Recycling center has processed waste records, so it was deactivated instead of deleted.",
        center,
      });
      return;
    }

    await RecyclingCenter.deleteOne({ _id: center._id });
    res.json({ success: true, message: "Recycling center deleted." });
  } catch (error) {
    console.error("Error deleting recycling center:", error);
    res.status(500).json({ success: false, message: "Failed to delete recycling center." });
  }
});

export default router;
