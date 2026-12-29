import { Request, Response, NextFunction } from "express";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { ObjectId } from "mongodb";
import { auth } from "../config/auth.js";
import { mongoDb } from "../config/db.js";
import type { UserRole } from "../types/auth.js";

const VALID_ROLES: ReadonlySet<string> = new Set([
  "ADMIN",
  "OPERATOR",
  "CUSTOMER",
]);

/**
 * Verifies the Bearer JWT issued by Better Auth and loads the current user's
 * authoritative role and active status from MongoDB.
 */
export async function verifyJwt(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({
        success: false,
        message: "Authentication required. Missing Bearer token.",
      });
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({
        success: false,
        message: "Authentication required. Empty token.",
      });
      return;
    }

    const jwks = (await auth.api.getJwks()) as JSONWebKeySet;
    const localJwks = createLocalJWKSet(jwks);
    const issuer = (
      process.env.BETTER_AUTH_URL ||
      process.env.FRONTEND_URL ||
      "http://localhost:3000"
    ).replace(/\/+$/, "");

    const { payload } = await jwtVerify(token, localJwks, {
      issuer,
      audience: issuer,
    });

    const userId = (payload.id as string | undefined) || payload.sub;
    if (!userId) {
      res.status(401).json({
        success: false,
        message: "Invalid token payload.",
      });
      return;
    }

    const userCollection = mongoDb.collection("user");
    const filter = ObjectId.isValid(userId)
      ? { $or: [{ _id: new ObjectId(userId) }, { id: userId }] }
      : { id: userId };

    const dbUser = await userCollection.findOne(filter);
    if (!dbUser) {
      res.status(401).json({
        success: false,
        message: "User account not found.",
      });
      return;
    }

    if (dbUser.isActive === false) {
      res.status(403).json({
        success: false,
        message: "Your account has been deactivated. Please contact Admin.",
      });
      return;
    }

    const roleStr = typeof dbUser.role === "string" ? dbUser.role : "CUSTOMER";
    const role: UserRole = VALID_ROLES.has(roleStr)
      ? (roleStr as UserRole)
      : "CUSTOMER";

    req.user = {
      id: dbUser._id.toString(),
      email: String(dbUser.email),
      name: String(dbUser.name),
      role,
      phone: typeof dbUser.phone === "string" ? dbUser.phone : undefined,
      image: typeof dbUser.image === "string" ? dbUser.image : null,
      isActive: dbUser.isActive !== false,
    };

    next();
  } catch (error) {
    console.error("JWT verification failed:", error);
    res.status(401).json({
      success: false,
      message: "Invalid or expired authentication token.",
    });
  }
}
