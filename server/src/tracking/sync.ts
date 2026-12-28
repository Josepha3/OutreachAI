import { randomUUID } from "node:crypto";
import type pg from "pg";
import { transaction } from "../db/transaction.js";
import type { GmailConfig } from "../gmail/config.js";
import { accessToken, expireAccessToken } from "../gmail/connection.js";
import { type Fetch, GoogleError } from "../gmail/google.js";
import { classify, isOwn, rfcMessageId } from "./classify.js";
import { getMessage, getProfile, getThread, listHistory, ReadError } from "./gmail-read.js";

/**
 * Sync in two durable steps, so it can stop anywhere and resume:
 *   1. ask Gmail what changed and flag those conversations (needs_check), then move the cursor;
 *   2. fetch each flagged thread and clear its flag.
 */

// threads.get costs 40 quota units, so this stays under Gmail's per-minute allowance.
export const THREADS_PER_RUN = 100;
const MAX_HISTORY_PAGES = 50;

/** They answered, it bounced, or the user already wrote again: a waiting follow-up must not go out. */
export async function dropFollowUps(db: pg.Pool | pg.PoolClient, conversationId: number): Promise<void> {
  await db.query(
    `UPDATE email_drafts SET status = 'rejected', version = version + 1, updated_at = now()
     WHERE follow_up_of = $1 AND status IN ('draft', 'approved')
       AND (EXISTS (SELECT 1 FROM replies WHERE conversation_id = $1 AND kind IN ('reply', 'bounce'))
         OR EXISTS (SELECT 1 FROM conversations c WHERE c.id = $1 AND c.manual_outbound_at > email_drafts.created_at))`,
    [conversationId],
  );
}

/** Gives every delivered or uncertain email a conversation. Safe to repeat. */
export async function adoptSends(pool: pg.Pool, userId: number): Promise<void> {
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(815, $1)", [userId]);
    const orphans = await client.query<{ id: number; account: string; thread: string | null }>(
      `SELECT id, sender_email AS account, NULLIF(gmail_thread_id, '') AS thread FROM gmail_sends
       WHERE user_id = $1 AND conversation_id IS NULL AND status IN ('sent', 'uncertain') ORDER BY id`,
      [userId],
    );
    for (const send of orphans.rows) {
      const existing = await client.query<{ id: number }>(
        "SELECT id FROM conversations WHERE user_id = $1 AND account_email = $2 AND thread_id = $3",
        [userId, send.account, send.thread],
      );
      const conversation =
        existing.rows[0] ??
        (
          await client.query<{ id: number }>(
            `INSERT INTO conversations (user_id, account_email, thread_id, contact_id, recipient_name, recipient_email, company, subject)
             SELECT s.user_id, s.sender_email, $2, c.id, s.recipient_name, s.recipient_email, coalesce(c.company, ''), s.subject
             FROM gmail_sends s
             LEFT JOIN email_drafts d ON d.id = s.draft_id
             LEFT JOIN contacts c ON c.id = d.contact_id
             WHERE s.id = $1 RETURNING id`,
            [send.id, send.thread],
          )
        ).rows[0]!;
      await client.query("UPDATE gmail_sends SET conversation_id = $2 WHERE id = $1", [send.id, conversation.id]);
    }
    // An uncertain email that Gmail answered later now has its thread.
    await client.query(
      `UPDATE conversations c SET thread_id = s.gmail_thread_id, needs_check = true FROM gmail_sends s
       WHERE c.user_id = $1 AND c.thread_id IS NULL AND s.conversation_id = c.id AND s.gmail_thread_id <> ''
         AND NOT EXISTS (SELECT 1 FROM conversations o WHERE o.user_id = c.user_id
                         AND o.account_email = c.account_email AND o.thread_id = s.gmail_thread_id)`,
      [userId],
    );
  });
}

type Target = { id: number; threadId: string; account: string };

/** Fetches one thread and stores what is new. Returns how many new real replies it found. */
async function checkThread(pool: pg.Pool, fetcher: Fetch, token: string, userId: number, target: Target): Promise<number> {
  // Note the flag count first: mail arriving while we read must stay flagged.
  const before = await pool.query<{ seq: number }>("SELECT change_seq AS seq FROM conversations WHERE id = $1", [target.id]);
  const thread = await getThread(fetcher, token, target.threadId);
  return transaction(pool, async (client) => {
    const own = await client.query<{ id: string }>(
      "SELECT gmail_message_id AS id FROM gmail_sends WHERE conversation_id = $1 AND gmail_message_id IS NOT NULL",
      [target.id],
    );
    const ours = new Set(own.rows.map((r) => r.id));
    let found = 0;
    let manual: number | null = null;
    let messageId: string | null = null;
    for (const message of thread.messages ?? []) {
      const at = Number(message.internalDate) || Date.now();
      if (ours.has(message.id)) {
        messageId = rfcMessageId(message) ?? messageId;
        continue;
      }
      if (isOwn(message, target.account)) {
        if (message.labelIds?.includes("SENT")) manual = Math.max(manual ?? 0, at);
        continue;
      }
      const incoming = classify(message, target.account)!;
      const inserted = await client.query(
        `INSERT INTO replies (user_id, conversation_id, gmail_message_id, from_email, from_name, kind, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (user_id, gmail_message_id) DO NOTHING`,
        [userId, target.id, message.id, incoming.fromEmail, incoming.fromName, incoming.kind, new Date(at)],
      );
      if (inserted.rowCount && incoming.kind === "reply") found += 1;
    }
    await client.query(
      `UPDATE conversations SET needs_check = (change_seq <> $4), checked_at = now(), unavailable = false,
         rfc_message_id = coalesce($2, rfc_message_id), manual_outbound_at = $3 WHERE id = $1`,
      [target.id, messageId, manual === null ? null : new Date(manual), before.rows[0]?.seq ?? 0],
    );
    await dropFollowUps(client, target.id);
    return found;
  });
}

async function tokenFor(pool: pg.Pool, config: GmailConfig, fetcher: Fetch, userId: number) {
  const row = await pool.query<{ email: string; status: string; canTrack: boolean }>(
    `SELECT email, status, can_track AS "canTrack" FROM gmail_connections WHERE user_id = $1`,
    [userId],
  );
  const account = row.rows[0];
  if (!account || account.status !== "active" || !account.canTrack) return null;
  return { email: account.email, token: await accessToken(pool, config, fetcher, userId, account.email) };
}

async function handleReadError(pool: pg.Pool, userId: number, error: unknown) {
  if (!(error instanceof ReadError)) return;
  if (error.problem === "auth") await expireAccessToken(pool, userId);
  if (error.problem === "permission") {
    await pool.query("UPDATE gmail_connections SET can_track = false WHERE user_id = $1", [userId]);
  }
}

/**
 * A live look at one conversation, used just before writing or sending a follow-up.
 * "unchecked" means the user has not granted read access. Failures throw.
 */
export async function checkNow(
  pool: pg.Pool,
  config: GmailConfig,
  fetcher: Fetch,
  userId: number,
  conversationId: number,
): Promise<"checked" | "unchecked"> {
  try {
    const access = await tokenFor(pool, config, fetcher, userId);
    if (!access) return "unchecked";
    const found = await pool.query<Target>(
      `SELECT id, thread_id AS "threadId", account_email AS account FROM conversations
       WHERE id = $1 AND user_id = $2 AND account_email = $3 AND thread_id IS NOT NULL`,
      [conversationId, userId, access.email],
    );
    if (!found.rows[0]) return "unchecked";
    await checkThread(pool, fetcher, access.token, userId, found.rows[0]);
    return "checked";
  } catch (error) {
    await handleReadError(pool, userId, error);
    throw error;
  }
}

export type SyncResult = {
  status: "ok" | "partial" | "failed" | "busy" | "off";
  checked: number;
  newReplies: number;
  remaining: number;
  error: string | null;
};

const nothing = { checked: 0, newReplies: 0, remaining: 0, error: null };

/** Step 1: flag what changed. A lost or missing cursor means check everything. */
async function discover(pool: pg.Pool, fetcher: Fetch, token: string, userId: number, account: string, cursor: string | null) {
  const save = (historyId: string) =>
    pool.query("UPDATE gmail_sync_state SET history_id = $2, account_email = $3 WHERE user_id = $1", [userId, historyId, account]);
  const flag = (threads: string[] | null) =>
    pool.query(
      `UPDATE conversations SET needs_check = true, change_seq = change_seq + 1
       WHERE user_id = $1 AND account_email = $2 AND ($3::text[] IS NULL OR thread_id = ANY($3))`,
      [userId, account, threads],
    );
  if (cursor) {
    try {
      let page: string | undefined;
      for (let i = 0; i < MAX_HISTORY_PAGES; i += 1) {
        const result = await listHistory(fetcher, token, cursor, page);
        const threads = (result.history ?? []).flatMap((h) => h.messagesAdded ?? []).map((m) => m.message?.threadId);
        const ids = threads.filter((t): t is string => Boolean(t));
        if (ids.length) await flag(ids);
        page = result.nextPageToken;
        if (!page) {
          if (result.historyId) await save(result.historyId);
          return;
        }
      }
    } catch (error) {
      if (!(error instanceof ReadError && error.problem === "missing")) throw error;
    }
  }
  // Read the cursor before flagging: anything arriving in between is seen next time.
  const { historyId } = await getProfile(fetcher, token);
  await flag(null);
  await save(historyId);
}

export async function syncUser(
  pool: pg.Pool,
  config: GmailConfig,
  fetcher: Fetch,
  userId: number,
  limit = THREADS_PER_RUN,
): Promise<SyncResult> {
  const lease = randomUUID();
  const claimed = await pool.query<{ cursor: string | null; account: string | null }>(
    `INSERT INTO gmail_sync_state AS s (user_id, lease_token, lease_until) VALUES ($1, $2, now() + interval '2 minutes')
     ON CONFLICT (user_id) DO UPDATE SET lease_token = EXCLUDED.lease_token, lease_until = EXCLUDED.lease_until
       WHERE s.lease_until IS NULL OR s.lease_until < now()
     RETURNING history_id AS cursor, account_email AS account`,
    [userId, lease],
  );
  if (!claimed.rows[0]) return { status: "busy", ...nothing };

  const result: SyncResult = { status: "ok", ...nothing };
  try {
    await adoptSends(pool, userId);
    const access = await tokenFor(pool, config, fetcher, userId);
    if (!access) {
      result.status = "off";
      return result;
    }
    const { email, token } = access;
    const { cursor, account } = claimed.rows[0];
    await discover(pool, fetcher, token, userId, email, account === email ? cursor : null);

    // Sends whose reply from Gmail lacked a thread id.
    const lost = await pool.query<{ id: number; messageId: string }>(
      `SELECT c.id, s.gmail_message_id AS "messageId" FROM conversations c
       JOIN gmail_sends s ON s.conversation_id = c.id AND s.gmail_message_id IS NOT NULL
       WHERE c.user_id = $1 AND c.account_email = $2 AND c.thread_id IS NULL AND NOT c.unavailable LIMIT 10`,
      [userId, email],
    );
    for (const { id, messageId } of lost.rows) {
      try {
        const { threadId } = await getMessage(fetcher, token, messageId);
        await pool.query("UPDATE conversations SET thread_id = $2, needs_check = true WHERE id = $1", [id, threadId]);
      } catch (error) {
        if (!(error instanceof ReadError && error.problem === "missing")) throw error;
        await pool.query("UPDATE conversations SET unavailable = true WHERE id = $1", [id]);
      }
    }

    const due = await pool.query<Target>(
      `SELECT id, thread_id AS "threadId", account_email AS account FROM conversations
       WHERE user_id = $1 AND account_email = $2 AND thread_id IS NOT NULL AND needs_check AND NOT unavailable
       ORDER BY greatest(checked_at, failed_at) NULLS FIRST, id LIMIT $3`,
      [userId, email, limit],
    );
    for (const target of due.rows) {
      // Keep the lease; stop if another run has taken over.
      const renewed = await pool.query(
        "UPDATE gmail_sync_state SET lease_until = now() + interval '2 minutes' WHERE user_id = $1 AND lease_token = $2",
        [userId, lease],
      );
      if (!renewed.rowCount) break;
      try {
        result.newReplies += await checkThread(pool, fetcher, token, userId, target);
        result.checked += 1;
      } catch (error) {
        if (!(error instanceof ReadError)) throw error;
        if (error.problem === "missing") {
          await pool.query("UPDATE conversations SET unavailable = true, needs_check = false WHERE id = $1", [target.id]);
        } else if (error.problem === "other") {
          // One odd thread must not block the rest.
          await pool.query("UPDATE conversations SET failed_at = now() WHERE id = $1", [target.id]);
          result.status = "partial";
          result.error = error.message;
        } else {
          throw error;
        }
      }
    }
    const left = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM conversations
       WHERE user_id = $1 AND account_email = $2 AND thread_id IS NOT NULL AND needs_check AND NOT unavailable`,
      [userId, email],
    );
    result.remaining = left.rows[0]!.n;
    if (result.remaining) result.status = "partial";
  } catch (error) {
    if (!(error instanceof ReadError || error instanceof GoogleError)) {
      result.status = "failed";
      result.error = "The sync stopped unexpectedly. Try again.";
      throw error;
    }
    await handleReadError(pool, userId, error);
    result.status = result.checked ? "partial" : "failed";
    result.error = error.message;
  } finally {
    const finished = result.status !== "off";
    await pool.query(
      `UPDATE gmail_sync_state SET lease_token = NULL, lease_until = NULL,
         last_sync_at = CASE WHEN $3 AND $4 <> 'failed' THEN now() ELSE last_sync_at END,
         last_status = CASE WHEN $3 THEN $4 ELSE last_status END,
         last_error = CASE WHEN $3 THEN $5 ELSE last_error END
       WHERE user_id = $1 AND lease_token = $2`,
      [userId, lease, finished, finished ? result.status : "ok", result.error],
    );
  }
  return result;
}
