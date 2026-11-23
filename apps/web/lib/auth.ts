import { minPasswordLength } from "./password-policy.ts";
import { eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getDb, type Database } from "../db/client.ts";
import { account, session, user, verification } from "../db/schema.ts";

export function authConfig() {
  const secret = process.env.BETTER_AUTH_SECRET;
  const baseURL = process.env.BETTER_AUTH_URL;
  if (!secret || secret.length < 32 || !baseURL) throw new Error("Autentificeringens konfiguration mangler");
  const url = new URL(baseURL);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.origin !== baseURL || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
    throw new Error("Autentificering kræver en HTTPS-origin eller lokal HTTP-loopback");
  }
  return { secret, baseURL };
}

export function createAuth(db: Database, config: ReturnType<typeof authConfig>) {
  return betterAuth({
    ...config,
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength, maxPasswordLength: 128 },
    user: { additionalFields: {
      role: { type: "string", required: true, defaultValue: "borrower", input: false },
      active: { type: "boolean", required: true, defaultValue: true, input: false },
    } },
    databaseHooks: {
      session: { create: { before: async (candidate) => {
        const [identity] = await db.select({ active: user.active }).from(user).where(eq(user.id, candidate.userId));
        return identity?.active === true;
      } } },
    },
    session: { expiresIn: 60 * 60 * 8, disableSessionRefresh: true, cookieCache: { enabled: false } },
    rateLimit: { enabled: true, window: 60, max: 30, customRules: { "/sign-in/email": { window: 60, max: 5 } } },
    advanced: { ipAddress: { ipAddressHeaders: [] }, database: { generateId: "uuid" }, useSecureCookies: config.baseURL.startsWith("https:") },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  auth ??= createAuth(getDb(), authConfig());
  return auth;
}
