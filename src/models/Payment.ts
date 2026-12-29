import mongoose, { Schema, type Document, type Types } from "mongoose";

export interface IPayment extends Document {
  requestId: Types.ObjectId;
  requestNumber: string;
  customerId: string;
  transactionId: string;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  status: "PENDING" | "PAID" | "FAILED";
  gatewayResponse?: unknown;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    requestId: {
      type: Schema.Types.ObjectId,
      ref: "CollectionRequest",
      required: true,
      index: true,
    },
    requestNumber: { type: String, required: true },
    customerId: { type: String, required: true, index: true },
    transactionId: { type: String, required: true, unique: true, index: true },
    stripeSessionId: { type: String, unique: true, sparse: true },
    stripePaymentIntentId: { type: String, index: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "USD" },
    paymentMethod: { type: String, default: "Stripe" },
    status: {
      type: String,
      enum: ["PENDING", "PAID", "FAILED"],
      default: "PENDING",
      index: true,
    },
    gatewayResponse: { type: Schema.Types.Mixed },
    paidAt: { type: Date },
  },
  { timestamps: true }
);

export const Payment =
  mongoose.models.Payment || mongoose.model<IPayment>("Payment", paymentSchema);
