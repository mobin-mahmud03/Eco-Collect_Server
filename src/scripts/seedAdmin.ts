import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import { connectDatabase, mongoDb, mongoClient } from "../config/db.js";
import { auth } from "../config/auth.js";

/**
 * Creates the initial Admin account securely from environment variables.
 * Public registration cannot create Admin accounts.
 */
async function seedAdmin(): Promise<void> {
  const adminEmail = process.env.ADMIN_EMAIL || "admin@ecocollect.com";
  const adminPassword = process.env.ADMIN_PASSWORD || "Admin@123456";
  const adminName = process.env.ADMIN_NAME || "Platform Admin";
  const adminPhone = process.env.ADMIN_PHONE || "+8801700000000";

  await connectDatabase();

  const userCollection = mongoDb.collection("user");
  const existing = await userCollection.findOne({ email: adminEmail });

  if (existing) {
    if (existing.role !== "ADMIN") {
      await userCollection.updateOne(
        { _id: existing._id },
        { $set: { role: "ADMIN", isActive: true, phone: adminPhone } }
      );
      console.log(`Updated existing user ${adminEmail} to ADMIN role.`);
    } else {
      console.log(`Admin account ${adminEmail} already exists.`);
    }
    await mongoose.disconnect();
    await mongoClient.close();
    process.exit(0);
  }

  await auth.api.signUpEmail({
    body: {
      email: adminEmail,
      password: adminPassword,
      name: adminName,
      phone: adminPhone,
    },
  });

  await userCollection.updateOne(
    { email: adminEmail },
    { $set: { role: "ADMIN", isActive: true, emailVerified: true } }
  );

  console.log(`Seeded initial Admin account: ${adminEmail}`);
  await mongoose.disconnect();
  await mongoClient.close();
  process.exit(0);
}

seedAdmin().catch((err) => {
  console.error("Failed to seed admin:", err);
  process.exit(1);
});
