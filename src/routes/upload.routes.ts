import { Router, type Request, type Response, type NextFunction } from "express";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { uploadImageMiddleware } from "../middleware/upload.js";
import { uploadBufferToCloudinary } from "../config/cloudinary.js";

const router = Router();

router.post(
  "/",
  verifyJwt,
  (req: Request, res: Response, next: NextFunction) => {
    uploadImageMiddleware.single("image")(req, res, (err) => {
      if (err) {
        res.status(400).json({
          success: false,
          message: err.message || "Image upload validation failed.",
        });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({
          success: false,
          message: "No image file provided.",
        });
        return;
      }

      const folder =
        typeof req.body?.folder === "string" && req.body.folder.trim()
          ? `smart-waste-platform/${req.body.folder.trim()}`
          : "smart-waste-platform/uploads";

      const uploaded = await uploadBufferToCloudinary(req.file.buffer, folder);
      res.status(201).json({
        success: true,
        url: uploaded.url,
        publicId: uploaded.publicId,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Image upload failed.";
      res.status(500).json({ success: false, message });
    }
  }
);

export default router;
