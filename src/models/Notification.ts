import mongoose, { Schema, type Document, type Types } from "mongoose";

export interface INotification extends Document {
  userId: string;
  title: string;
  message: string;
  type: string;
  relatedRequestId?: Types.ObjectId;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, default: "INFO" },
    relatedRequestId: { type: Schema.Types.ObjectId, ref: "CollectionRequest" },
    isRead: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

notificationSchema.index({ userId: 1, createdAt: -1 });

export const Notification =
  mongoose.models.Notification ||
  mongoose.model<INotification>("Notification", notificationSchema);
