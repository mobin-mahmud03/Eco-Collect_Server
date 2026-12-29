import { Router } from "express";
import { Types } from "mongoose";
import { WasteCategory } from "../models/WasteCategory.js";
import { ServiceArea } from "../models/ServiceArea.js";

const router = Router();

/**
 * GET /api/public/categories - Fetch all active waste categories
 */
router.get("/categories", async (_req, res) => {
  try {
    const categories = await WasteCategory.find({ isActive: true })
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, categories });
  } catch (error) {
    console.error("Error fetching public categories:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load waste categories.",
    });
  }
});

/**
 * GET /api/public/categories/:id - Fetch a single active waste category
 */
router.get("/categories/:id", async (req, res) => {
  try {
    if (!Types.ObjectId.isValid(req.params.id)) {
      res.status(400).json({ success: false, message: "Invalid category ID." });
      return;
    }

    const category = await WasteCategory.findOne({
      _id: req.params.id,
      isActive: true,
    }).lean();

    if (!category) {
      res.status(404).json({ success: false, message: "Category not found." });
      return;
    }

    res.json({ success: true, category });
  } catch (error) {
    console.error("Error fetching category details:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load category details.",
    });
  }
});

/**
 * GET /api/public/areas - Fetch all active service areas
 */
router.get("/areas", async (_req, res) => {
  try {
    const areas = await ServiceArea.find({ isActive: true })
      .sort({ cityOrDistrict: 1, name: 1 })
      .lean();
    res.json({ success: true, areas });
  } catch (error) {
    console.error("Error fetching service areas:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load service areas.",
    });
  }
});

export default router;
