import dotenv from "dotenv";
import mongoose from "mongoose";
import { MongoClient, Db } from "mongodb";

dotenv.config();

const MONGODB_URI =
  process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/smart_waste_platform";

export const mongoClient = new MongoClient(MONGODB_URI);
export const mongoDb: Db = mongoClient.db();

let isConnected = false;

/**
 * Connects both the native MongoDB client (used by Better Auth) and Mongoose.
 */
export async function connectDatabase(): Promise<void> {
  if (isConnected) return;

  await mongoClient.connect();
  await mongoose.connect(MONGODB_URI);
  isConnected = true;
  console.log("Connected to MongoDB (Mongoose + Better Auth)");
}
