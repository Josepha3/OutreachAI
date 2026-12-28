export type GmailConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  key: Buffer;
  dailyLimit: number;
  simulated?: boolean; // demo mode: pretend Gmail, fictional addresses only
};

export const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
// Optional, asked for separately: message headers only (never bodies), to notice replies.
export const TRACK_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
// openid and email only tell us which account was connected. These cannot read mail.
export const SCOPES = ["openid", "email", SEND_SCOPE];
export const CALLBACK_PATH = "/api/gmail/callback";

/** null means Gmail is switched off; the rest of the app works as before. */
export function gmailConfig(env: NodeJS.ProcessEnv = process.env): GmailConfig | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, TOKEN_ENCRYPTION_KEY: rawKey } = env;
  // Automated tests pass their own settings; real credentials are never picked up by accident.
  if (env === process.env && env.NODE_ENV === "test") return null;
  if (!clientId && !clientSecret && !rawKey) return null;
  if (!clientId || !clientSecret || !rawKey) {
    throw new Error("Set all of GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and TOKEN_ENCRYPTION_KEY, or none of them");
  }
  const key = Buffer.from(rawKey, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 random bytes in base64");
  const redirectUri = env.GOOGLE_REDIRECT_URI || `http://localhost:5173${CALLBACK_PATH}`;
  const url = new URL(redirectUri);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.pathname !== CALLBACK_PATH || (url.protocol !== "https:" && !local)) {
    throw new Error(`GOOGLE_REDIRECT_URI must end in ${CALLBACK_PATH} and use HTTPS unless it is localhost`);
  }
  const limit = Number(env.GMAIL_DAILY_LIMIT || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("GMAIL_DAILY_LIMIT must be 1 to 50");
  return { clientId, clientSecret, redirectUri, key, dailyLimit: limit };
}
