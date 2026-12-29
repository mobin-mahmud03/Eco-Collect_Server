import mongoose, { Schema, type Document, type Types } from "mongoose";

export type RequestStatus =
  | "REQUESTED"
  | "APPROVED"
  | "REJECTED"
  | "SCHEDULED"
  | "COLLECTED"
  | "AWAITING_PAYMENT"
  | "PAID"
  | "COMPLETED"
  | "CANCELLED";

export type PaymentStatus = "UNPAID" | "PENDING" | "PAID" | "FAILED";

export interface IRequestItem {
  categoryId: Types.ObjectId;
  categoryName: string;
  unitPricePerKg: number;
  estimatedWeightKg: number;
  description?: string;
  wasteImage?: string;
  actualWeightKg?: number;
  recyclableWeightKg?: number;
  nonRecyclableWeightKg?: number;
  recyclingCenterId?: Types.ObjectId;
  recyclingCenterName?: string;
  processingNotes?: string;
  processedAt?: Date;
  processingStatus: "PENDING" | "PROCESSED";
}

export interface IStatusHistoryEntry {
  status: RequestStatus;
  changedBy: string;
  changedByRole: string;
  note?: string;
  timestamp: Date;
}

export interface ICollectionRequest extends Document {
  requestNumber: string;
  customerId: string;
  customerSnapshot: {
    name: string;
    email: string;
    phone?: string;
  };
  operatorId?: string | null;
  operatorSnapshot?: {
    name: string;
    email: string;
    phone?: string;
  };
  items: IRequestItem[];
  pickupInfo: {
    address: string;
    areaId: Types.ObjectId;
    areaName: string;
    cityOrDistrict: string;
    preferredDate: Date;
    preferredTimeSlot: string;
    instructions?: string;
  };
  scheduleInfo?: {
    confirmedDate?: Date;
    confirmedTimeSlot?: string;
    scheduledAt?: Date;
  };
  collectionInfo?: {
    proofImage?: string;
    notes?: string;
    collectedAt?: Date;
  };
  estimatedFee: number;
  finalFee?: number;
  requestStatus: RequestStatus;
  paymentStatus: PaymentStatus;
  rejectionReason?: string;
  cancellationReason?: string;
  statusHistory: IStatusHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const requestItemSchema = new Schema<IRequestItem>(
  {
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: "WasteCategory",
      required: true,
    },
    categoryName: { type: String, required: true },
    unitPricePerKg: { type: Number, required: true, min: 0 },
    estimatedWeightKg: { type: Number, required: true, min: 0.1 },
    description: { type: String, default: "" },
    wasteImage: { type: String, default: "" },
    actualWeightKg: { type: Number, min: 0 },
    recyclableWeightKg: { type: Number, min: 0 },
    nonRecyclableWeightKg: { type: Number, min: 0 },
    recyclingCenterId: { type: Schema.Types.ObjectId, ref: "RecyclingCenter" },
    recyclingCenterName: { type: String },
    processingNotes: { type: String },
    processedAt: { type: Date },
    processingStatus: {
      type: String,
      enum: ["PENDING", "PROCESSED"],
      default: "PENDING",
    },
  },
  { _id: false }
);

const statusHistorySchema = new Schema<IStatusHistoryEntry>(
  {
    status: {
      type: String,
      enum: [
        "REQUESTED",
        "APPROVED",
        "REJECTED",
        "SCHEDULED",
        "COLLECTED",
        "AWAITING_PAYMENT",
        "PAID",
        "COMPLETED",
        "CANCELLED",
      ],
      required: true,
    },
    changedBy: { type: String, required: true },
    changedByRole: { type: String, required: true },
    note: { type: String },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const collectionRequestSchema = new Schema<ICollectionRequest>(
  {
    requestNumber: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    customerId: { type: String, required: true, index: true },
    customerSnapshot: {
      name: { type: String, required: true },
      email: { type: String, required: true },
      phone: { type: String },
    },
    operatorId: { type: String, default: null, index: true },
    operatorSnapshot: {
      name: { type: String },
      email: { type: String },
      phone: { type: String },
    },
    items: {
      type: [requestItemSchema],
      required: true,
      validate: [(v: IRequestItem[]) => v.length > 0, "At least one item is required"],
    },
    pickupInfo: {
      address: { type: String, required: true, trim: true },
      areaId: {
        type: Schema.Types.ObjectId,
        ref: "ServiceArea",
        required: true,
      },
      areaName: { type: String, required: true },
      cityOrDistrict: { type: String, required: true },
      preferredDate: { type: Date, required: true },
      preferredTimeSlot: { type: String, required: true },
      instructions: { type: String, default: "" },
    },
    scheduleInfo: {
      confirmedDate: { type: Date },
      confirmedTimeSlot: { type: String },
      scheduledAt: { type: Date },
    },
    collectionInfo: {
      proofImage: { type: String },
      notes: { type: String },
      collectedAt: { type: Date },
    },
    estimatedFee: { type: Number, required: true, min: 0 },
    finalFee: { type: Number, min: 0 },
    requestStatus: {
      type: String,
      enum: [
        "REQUESTED",
        "APPROVED",
        "REJECTED",
        "SCHEDULED",
        "COLLECTED",
        "AWAITING_PAYMENT",
        "PAID",
        "COMPLETED",
        "CANCELLED",
      ],
      default: "REQUESTED",
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ["UNPAID", "PENDING", "PAID", "FAILED"],
      default: "UNPAID",
      index: true,
    },
    rejectionReason: { type: String },
    cancellationReason: { type: String },
    statusHistory: { type: [statusHistorySchema], default: [] },
  },
  { timestamps: true }
);

collectionRequestSchema.index({ customerId: 1, createdAt: -1 });
collectionRequestSchema.index({ requestStatus: 1, paymentStatus: 1, createdAt: -1 });

export const CollectionRequest =
  mongoose.models.CollectionRequest ||
  mongoose.model<ICollectionRequest>("CollectionRequest", collectionRequestSchema);
