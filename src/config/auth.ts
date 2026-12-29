import "dotenv/config";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins/jwt";
import { mongoClient, mongoDb } from "./db.js";

const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(
  /\/+$/,
  ""
);
const betterAuthUrl = (process.env.BETTER_AUTH_URL || frontendUrl).replace(
  /\/+$/,
  ""
);
const isHttps = betterAuthUrl.startsWith("https://");
const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

export const auth = betterAuth({
  baseURL: betterAuthUrl,
  secret: process.env.BETTER_AUTH_SECRET,
  database: mongodbAdapter(mongoDb, {
    client: mongoClient,
  }),
  trustedOrigins: Array.from(new Set([frontendUrl, betterAuthUrl])),
  onAPIError: {
    errorURL: `${frontendUrl}/login`,
  },
  advanced: {
    useSecureCookies: isHttps,
    defaultCookieAttributes: {
      sameSite: "lax",
      secure: isHttps,
      httpOnly: true,
      path: "/",
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ["google"],
      allowDifferentEmails: false,
      requireLocalEmailVerified: false,
    },
  },
  ...(googleClientId && googleClientSecret
    ? {
        socialProviders: {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
          },
        },
      }
    : {}),
  user: {
    additionalFields: {
      phone: {
        type: "string",
        required: false,
        input: true,
      },
      role: {
        type: "string",
        required: false,
        defaultValue: "CUSTOMER",
        // Prevent public registration or profile updates from setting role
        input: false,
      },
      isActive: {
        type: "boolean",
        required: false,
        defaultValue: true,
        input: false,
      },
    },
  },
  plugins: [
    jwt({
      jwt: {
        definePayload: ({ user }) => ({
          id: user.id,
          email: user.email,
          name: user.name,
          role: (user as { role?: string }).role || "CUSTOMER",
        }),
      },
    }),
  ],
});
