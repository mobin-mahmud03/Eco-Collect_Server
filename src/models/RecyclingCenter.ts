import mongoose, { Schema, type Document } from "mongoose";

export interface IRecyclingCenter extends Document {
  name: string;
  address: string;
  cityOrDistrict: string;
  contactPhone: string;
  contactEmail?: string;
  acceptedMaterials: string[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const recyclingCenterSchema = new Schema<IRecyclingCenter>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    address: { type: String, required: true, trim: true },
    cityOrDistrict: { type: String, required: true, trim: true },
    contactPhone: { type: String, required: true, trim: true },
    contactEmail: { type: String, default: "", trim: true },
    acceptedMaterials: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const RecyclingCenter =
  mongoose.models.RecyclingCenter ||
  mongoose.model<IRecyclingCenter>("RecyclingCenter", recyclingCenterSchema);
