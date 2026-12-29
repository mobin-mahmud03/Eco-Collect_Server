import mongoose, { Schema, type Document } from "mongoose";

export interface IWasteCategory extends Document {
  name: string;
  description: string;
  image: string;
  examples: string[];
  pricePerKg: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const wasteCategorySchema = new Schema<IWasteCategory>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, required: true, trim: true },
    image: { type: String, required: true, trim: true },
    examples: { type: [String], default: [] },
    pricePerKg: { type: Number, required: true, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const WasteCategory =
  mongoose.models.WasteCategory ||
  mongoose.model<IWasteCategory>("WasteCategory", wasteCategorySchema);
