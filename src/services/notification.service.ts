import { Types } from "mongoose";
import { Notification } from "../models/Notification.js";
import { mongoDb } from "../config/db.js";

interface CreateNotificationInput {
  userId: string;
  title: string;
  message: string;
  type?: string;
  relatedRequestId?: Types.ObjectId | string;
}

export async function createNotification(
  input: CreateNotificationInput
): Promise<void> {
  try {
    await Notification.create({
      userId: input.userId,
      title: input.title,
      message: input.message,
      type: input.type || "INFO",
      relatedRequestId: input.relatedRequestId,
    });
  } catch (error) {
    console.error("Failed to create notification:", error);
  }
}

export async function notifyAllAdmins(
  title: string,
  message: string,
  relatedRequestId?: Types.ObjectId | string
): Promise<void> {
  try {
    const admins = await mongoDb
      .collection("user")
      .find({ role: "ADMIN", isActive: { $ne: false } })
      .project({ _id: 1 })
      .toArray();

    if (admins.length === 0) return;

    await Notification.insertMany(
      admins.map((admin) => ({
        userId: admin._id.toString(),
        title,
        message,
        type: "REQUEST",
        relatedRequestId,
        isRead: false,
      }))
    );
  } catch (error) {
    console.error("Failed to notify admins:", error);
  }
}
