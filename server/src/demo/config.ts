import { createHash } from "node:crypto";
import type { GmailConfig } from "../gmail/config.js";

export const demoUser = { email: "demo@outreachai.example", password: "demo-outreachai-password" };
export const demoMailbox = "jordan.avery@outreachai.example";

/** Public on purpose: it only protects pretend tokens in the demo database. */
export const demoGmailConfig: GmailConfig = {
  clientId: "demo",
  clientSecret: "demo",
  redirectUri: "http://localhost:5173/api/gmail/callback",
  key: createHash("sha256").update("outreachai-demo").digest(),
  dailyLimit: 50,
  simulated: true,
};

/** Demo data lives in its own database, so it can never mix with real outreach. */
export function demoDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  let value = env.DEMO_DATABASE_URL;
  if (!value) {
    if (!env.DATABASE_URL) throw new Error("Database URL is missing. Copy .env.example to .env.");
    const url = new URL(env.DATABASE_URL);
    url.pathname = "/outreachai_demo";
    value = url.toString();
  }
  if (!new URL(value).pathname.endsWith("_demo")) throw new Error("The demo database name must end in _demo");
  return value;
}
