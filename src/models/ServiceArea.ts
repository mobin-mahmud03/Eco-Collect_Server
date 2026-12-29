import mongoose, { Schema, type Document } from "mongoose";

export interface IServiceArea extends Document {
  name: string;
  cityOrDistrict: string;
  description: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const serviceAreaSchema = new Schema<IServiceArea>(
  {
    name: { type: String, required: true, trim: true },
    cityOrDistrict: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

serviceAreaSchema.index({ name: 1, cityOrDistrict: 1 }, { unique: true });

export const ServiceArea =
  mongoose.models.ServiceArea ||
  mongoose.model<IServiceArea>("ServiceArea", serviceAreaSchema);
