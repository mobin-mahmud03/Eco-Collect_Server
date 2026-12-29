import { Router } from "express";
import { verifyJwt } from "../middleware/verifyJwt.js";
import { Notification } from "../models/Notification.js";

const router = Router();

router.use(verifyJwt);

/**
 * GET /api/notifications - Fetch logged-in user's notifications
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.user!.id;
    const notifications = await Notification.find({ userId })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    const unreadCount = await Notification.countDocuments({
      userId,
      isRead: false,
    });

    res.json({
      success: true,
      notifications,
      unreadCount,
    });
  } catch (error) {
    console.error("Error fetching notifications:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch notifications.",
    });
  }
});

/**
 * PATCH /api/notifications/read-all - Mark all user notifications as read
 */
router.patch("/read-all", async (req, res) => {
  try {
    await Notification.updateMany(
      { userId: req.user!.id, isRead: false },
      { $set: { isRead: true } }
    );
    res.json({ success: true, message: "All notifications marked as read." });
  } catch (error) {
    console.error("Error marking all notifications read:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update notifications.",
    });
  }
});

/**
 * PATCH /api/notifications/:id/read - Mark a single notification as read
 */
router.patch("/:id/read", async (req, res) => {
  try {
    const updated = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.user!.id },
      { $set: { isRead: true } },
      { new: true }
    );
    if (!updated) {
      res.status(404).json({ success: false, message: "Notification not found." });
      return;
    }
    res.json({ success: true, notification: updated });
  } catch (error) {
    console.error("Error marking notification read:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update notification.",
    });
  }
});

export default router;
