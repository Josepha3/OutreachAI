import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import { SCOPES, SEND_SCOPE, TRACK_SCOPE, type GmailConfig } from "./config.js";
import { transaction } from "../db/transaction.js";
import { decrypt, encrypt } from "./crypto.js";
import * as google from "./google.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const context = (userId: number, kind: "refresh" | "access") => `gmail:${userId}:${kind}`;
export const STATE_MINUTES = 10;

type Row = {
  google_sub: string;
  email: string;
  refresh_token_enc: string;
  access_token_enc: string;
  access_expires_at: Date;
  status: "active" | "needs_reconnect";
  can_track: boolean;
};

async function findRow(pool: pg.Pool, userId: number): Promise<Row | null> {
  return (await pool.query<Row>("SELECT * FROM gmail_connections WHERE user_id = $1", [userId])).rows[0] ?? null;
}

export async function connectionStatus(pool: pg.Pool, userId: number) {
  const row = await findRow(pool, userId);
  return row ? { email: row.email, needsReconnect: row.status !== "active", canTrack: row.can_track } : null;
}

/** Records a consent attempt and returns Google's URL plus the value for the browser's cookie. */
export async function beginConnect(pool: pg.Pool, config: GmailConfig, userId: number, sessionToken: string, tracking = false) {
  const state = randomBytes(32).toString("base64url");
  const cookie = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  await pool.query("DELETE FROM gmail_oauth_states WHERE expires_at < now()");
  await pool.query(
    `INSERT INTO gmail_oauth_states (state_hash, cookie_hash, session_hash, user_id, code_verifier, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))
     ON CONFLICT (user_id) DO UPDATE SET state_hash = EXCLUDED.state_hash, cookie_hash = EXCLUDED.cookie_hash,
       session_hash = EXCLUDED.session_hash, code_verifier = EXCLUDED.code_verifier, used = false, expires_at = EXCLUDED.expires_at`,
    [sha256(state), sha256(cookie), sha256(sessionToken), userId, verifier, STATE_MINUTES],
  );
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: [...SCOPES, ...(tracking ? [TRACK_SCOPE] : [])].join(" "),
    access_type: "offline", // gives a refresh token
    prompt: "consent select_account",
    state,
    code_challenge: sha256(verifier).toString("base64url"),
    code_challenge_method: "S256",
  });
  return { url: `${google.AUTH_URL}?${query}`, cookie };
}

/** Uses up a state, only for the browser that started it and while it is still logged in. */
export async function consumeState(pool: pg.Pool, state: string, cookie: string) {
  const result = await pool.query<{ userId: number; verifier: string; stateHash: Buffer }>(
    `UPDATE gmail_oauth_states s SET used = true FROM sessions x
     WHERE s.state_hash = $1 AND s.cookie_hash = $2 AND s.expires_at > now() AND NOT s.used
       AND x.token_hash = s.session_hash AND x.expires_at > now()
     RETURNING s.user_id AS "userId", s.code_verifier AS verifier, s.state_hash AS "stateHash"`,
    [sha256(state), sha256(cookie)],
  );
  return result.rows[0] ?? null;
}

/** Revoking removes the whole grant, so it is skipped while any row still uses that Google account. */
async function revokeIfUnused(pool: pg.Pool, send: google.Fetch, sub: string, token: string) {
  const used = await pool.query("SELECT 1 FROM gmail_connections WHERE google_sub = $1 LIMIT 1", [sub]);
  return used.rowCount ? false : google.revoke(send, token);
}

export type ConnectResult = "connected" | "cancelled" | "no_permission" | "failed";

export async function finishConnect(
  pool: pg.Pool,
  config: GmailConfig,
  send: google.Fetch,
  attempt: { userId: number; verifier: string; stateHash: Buffer },
  code: string,
): Promise<ConnectResult> {
  const { userId } = attempt;
  const tokens = await google.exchangeCode(config, send, code, attempt.verifier);
  const who = google.identity(config, tokens.idToken);
  if (!who || !tokens.refreshToken) return "failed";
  const refreshToken = tokens.refreshToken;
  // Google lets people untick individual permissions.
  if (!tokens.scopes.includes(SEND_SCOPE)) {
    await revokeIfUnused(pool, send, who.sub, refreshToken);
    return "no_permission";
  }
  const previous = await findRow(pool, userId);
  // Disconnecting, logging out or starting again removes the attempt; then nothing is saved.
  const saved = await transaction(pool, async (client) => {
    const live = await client.query("DELETE FROM gmail_oauth_states WHERE state_hash = $1", [attempt.stateHash]);
    if (!live.rowCount) return false;
    await client.query(
      `INSERT INTO gmail_connections (user_id, google_sub, email, refresh_token_enc, access_token_enc, access_expires_at, can_track)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET google_sub = EXCLUDED.google_sub, email = EXCLUDED.email,
         refresh_token_enc = EXCLUDED.refresh_token_enc, access_token_enc = EXCLUDED.access_token_enc,
         access_expires_at = EXCLUDED.access_expires_at, status = 'active', connected_at = now(),
         can_track = EXCLUDED.can_track`,
      [
        userId,
        who.sub,
        who.email,
        encrypt(config.key, refreshToken, context(userId, "refresh")),
        encrypt(config.key, tokens.accessToken, context(userId, "access")),
        tokens.expiresAt,
        tokens.scopes.includes(TRACK_SCOPE),
      ],
    );
    return true;
  });
  if (!saved) {
    await revokeIfUnused(pool, send, who.sub, refreshToken);
    return "cancelled";
  }
  // Switching accounts: give up access to the old one.
  if (previous && previous.google_sub !== who.sub) {
    const old = readToken(config, previous.refresh_token_enc, context(userId, "refresh"));
    if (old) await revokeIfUnused(pool, send, previous.google_sub, old);
  }
  return "connected";
}

function readToken(config: GmailConfig, stored: string, ctx: string): string | null {
  try {
    return decrypt(config.key, stored, ctx);
  } catch {
    return null; // the key changed or the value was tampered with
  }
}

export async function disconnect(pool: pg.Pool, config: GmailConfig, send: google.Fetch, userId: number) {
  // Delete first: whatever Google says, this app can no longer use the account.
  // Pending consent goes first, so a callback in progress cannot reconnect afterwards.
  const row = await transaction(pool, async (client) => {
    await client.query("DELETE FROM gmail_oauth_states WHERE user_id = $1", [userId]);
    return (await client.query<Row>("DELETE FROM gmail_connections WHERE user_id = $1 RETURNING *", [userId])).rows[0];
  });
  if (!row) return { revoked: false };
  const token = readToken(config, row.refresh_token_enc, context(userId, "refresh"));
  return { revoked: token ? await revokeIfUnused(pool, send, row.google_sub, token) : false };
}

async function needsReconnect(pool: pg.Pool, userId: number, refreshEnc: string) {
  // Only if it is still the same connection: the user may have just reconnected.
  await pool.query(
    "UPDATE gmail_connections SET status = 'needs_reconnect' WHERE user_id = $1 AND refresh_token_enc = $2",
    [userId, refreshEnc],
  );
}

export const RECONNECT = "Reconnect your Gmail account.";

/** A usable access token for the given account, refreshed if it is about to expire. */
export async function accessToken(
  pool: pg.Pool,
  config: GmailConfig,
  send: google.Fetch,
  userId: number,
  expectedEmail: string,
): Promise<string> {
  const row = await findRow(pool, userId);
  if (!row || row.email !== expectedEmail) throw new google.GoogleError("The connected Gmail account changed.");
  if (row.status !== "active") throw new google.GoogleError(RECONNECT);
  const refresh = readToken(config, row.refresh_token_enc, context(userId, "refresh"));
  if (!refresh) {
    await needsReconnect(pool, userId, row.refresh_token_enc);
    throw new google.GoogleError(RECONNECT);
  }
  if (row.access_expires_at.getTime() > Date.now() + 60_000) {
    const current = readToken(config, row.access_token_enc, context(userId, "access"));
    if (current) return current;
  }
  try {
    const tokens = await google.refreshTokens(config, send, refresh);
    await pool.query(
      `UPDATE gmail_connections SET access_token_enc = $3, access_expires_at = $4
       WHERE user_id = $1 AND refresh_token_enc = $2`,
      [userId, row.refresh_token_enc, encrypt(config.key, tokens.accessToken, context(userId, "access")), tokens.expiresAt],
    );
    return tokens.accessToken;
  } catch (error) {
    if (error instanceof google.GoogleError && error.invalidGrant) {
      await needsReconnect(pool, userId, row.refresh_token_enc);
      throw new google.GoogleError(`${error.message} ${RECONNECT}`, true);
    }
    throw error;
  }
}

export async function expireAccessToken(pool: pg.Pool, userId: number) {
  await pool.query("UPDATE gmail_connections SET access_expires_at = now() WHERE user_id = $1", [userId]);
}
