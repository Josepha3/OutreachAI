import type { GmailConfig } from "./config.js";

/** The only file that talks to Google. Errors never include tokens or response bodies. */

export type Fetch = typeof fetch;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export class GoogleError extends Error {
  constructor(message: string, readonly invalidGrant = false) {
    super(message);
  }
}

export type Tokens = {
  accessToken: string;
  expiresAt: Date;
  refreshToken?: string;
  scopes: string[];
  idToken?: string;
};

async function tokenRequest(config: GmailConfig, send: Fetch, fields: Record<string, string>): Promise<Tokens> {
  let res: Response;
  let data: Record<string, unknown>;
  try {
    res = await send(TOKEN_URL, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...fields }),
    });
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new GoogleError("Could not reach Google. Check your connection and try again.");
  }
  if (!res.ok || typeof data.access_token !== "string") {
    if (data.error === "invalid_grant") throw new GoogleError("Google access expired or was removed.", true);
    throw new GoogleError("Google refused the request. Check the client ID and secret.");
  }
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (Number(data.expires_in) || 3600) * 1000),
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
    scopes: typeof data.scope === "string" ? data.scope.split(" ") : [],
    idToken: typeof data.id_token === "string" ? data.id_token : undefined,
  };
}

export const exchangeCode = (config: GmailConfig, send: Fetch, code: string, verifier: string) =>
  tokenRequest(config, send, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: config.redirectUri,
  });

export const refreshTokens = (config: GmailConfig, send: Fetch, refreshToken: string) =>
  tokenRequest(config, send, { grant_type: "refresh_token", refresh_token: refreshToken });

/** Best effort; false means the user should remove access in their Google account. */
export async function revoke(send: Fetch, token: string): Promise<boolean> {
  try {
    const res = await send(REVOKE_URL, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Who was connected. The token came straight from Google over TLS, so OpenID Connect
 * allows reading it without checking the signature; audience, issuer and expiry are checked.
 */
export function identity(config: GmailConfig, idToken: string | undefined) {
  try {
    const claims = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString("utf8"));
    const ok =
      claims.aud === config.clientId &&
      ["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) &&
      claims.exp * 1000 > Date.now() &&
      claims.email_verified === true &&
      typeof claims.sub === "string" &&
      typeof claims.email === "string" &&
      /^[^\s<>,;"]+@[^\s<>,;"]+$/.test(claims.email);
    return ok ? { sub: claims.sub as string, email: (claims.email as string).toLowerCase() } : null;
  } catch {
    return null;
  }
}

export type SendOutcome =
  | { status: "sent"; messageId: string; threadId: string }
  | { status: "failed"; error: string; authExpired?: boolean }
  | { status: "uncertain"; error: string };

// The connection was never made, so Gmail cannot have received anything.
const NEVER_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * Makes exactly one attempt. "failed" is only used when Gmail certainly did not accept
 * the message; anything doubtful is "uncertain" and must not be retried automatically.
 */
export async function sendRaw(send: Fetch, accessToken: string, raw: string, threadId?: string): Promise<SendOutcome> {
  const unknown: SendOutcome = {
    status: "uncertain",
    error: "No clear answer from Gmail. The email may or may not have been sent.",
  };
  let res: Response;
  try {
    res = await send(SEND_URL, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(threadId ? { raw, threadId } : { raw }),
    });
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    return code && NEVER_CONNECTED.has(code)
      ? { status: "failed", error: "Could not connect to Gmail. Nothing was sent." }
      : unknown;
  }
  if (res.ok) {
    const data = (await res.json().catch(() => null)) as { id?: unknown; threadId?: unknown } | null;
    return typeof data?.id === "string"
      ? { status: "sent", messageId: data.id, threadId: typeof data.threadId === "string" ? data.threadId : "" }
      : unknown;
  }
  // These statuses mean the request was rejected before anything was accepted.
  if (res.status === 401) {
    return { status: "failed", error: "Gmail rejected the sign-in. Nothing was sent. Try again.", authExpired: true };
  }
  if (res.status === 429) {
    return { status: "failed", error: "Gmail's sending limit was reached. Nothing was sent. Try again later." };
  }
  if (res.status === 403) {
    return { status: "failed", error: "Gmail refused: a limit or permission problem. Nothing was sent." };
  }
  if (res.status === 400 || res.status === 404 || res.status === 413) {
    return { status: "failed", error: "Gmail rejected the message. Check the recipient address. Nothing was sent." };
  }
  return unknown;
}
