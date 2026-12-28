import { randomUUID } from "node:crypto";
import type pg from "pg";
import { transaction } from "../db/transaction.js";
import type { GmailConfig } from "./config.js";
import { accessToken, expireAccessToken } from "./connection.js";
import * as google from "./google.js";
import { buildRawMessage, recipientProblem } from "./message.js";
import { blockedReason } from "../tracking/followup.js";
import { ReadError } from "../tracking/gmail-read.js";
import { type Conversation, findConversation } from "../tracking/repository.js";
import { checkNow } from "../tracking/sync.js";

/**
 * Lifecycle of one attempt:
 *   pending  recorded; Gmail has not been called
 *   sending  the call to Gmail is about to happen or is in progress
 *   sent     Gmail returned a message id
 *   failed   Gmail certainly did not accept it; the draft is approved again
 *   uncertain  unknown; only the user can settle it
 */
export type SendStatus = "pending" | "sending" | "sent" | "failed" | "uncertain";

export type Send = {
  id: number;
  draftId: number | null;
  senderEmail: string;
  recipientName: string;
  recipientEmail: string;
  subject: string;
  body: string;
  messageId: string;
  status: SendStatus;
  gmailMessageId: string | null;
  error: string | null;
  resolvedByUser: boolean;
  createdAt: Date;
};

const columns = `id, draft_id AS "draftId", sender_email AS "senderEmail", recipient_name AS "recipientName",
  recipient_email AS "recipientEmail", subject, body, message_id AS "messageId", status,
  gmail_message_id AS "gmailMessageId", error, resolved_by_user AS "resolvedByUser", created_at AS "createdAt"`;

export async function listSends(pool: pg.Pool, userId: number): Promise<Send[]> {
  // Unsettled ones first, so they can never drop off the end of the list.
  const sql = `SELECT ${columns} FROM gmail_sends WHERE user_id = $1
    ORDER BY (status IN ('pending', 'sending', 'uncertain')) DESC, id DESC LIMIT 200`;
  return (await pool.query<Send>(sql, [userId])).rows;
}

/** Attempts in the last 24 hours that used up some of the allowance. */
export async function usedToday(db: pg.Pool | pg.PoolClient, userId: number): Promise<number> {
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM gmail_sends
     WHERE user_id = $1 AND status <> 'failed' AND created_at > now() - interval '24 hours'`,
    [userId],
  );
  return result.rows[0]!.n;
}

// Longer than the token and send timeouts together.
const STALE = "2 minutes";

// Attempts this server is still working on. A laptop that sleeps mid-send can make one look
// abandoned by the clock; it must not be settled while an answer can still arrive.
// (This assumes one server process.)
const inFlight = new Set<number>();

/**
 * Settles attempts abandoned by a crash or restart. A 'pending' one never reached
 * Gmail; a 'sending' one might have.
 */
export async function recoverStale(pool: pg.Pool, userId: number): Promise<void> {
  await transaction(pool, async (client) => {
    const dead = await client.query<{ draftId: number | null }>(
      `UPDATE gmail_sends SET status = 'failed', error = 'The app stopped before contacting Gmail. Nothing was sent.',
         updated_at = now()
       WHERE user_id = $1 AND status = 'pending' AND updated_at < now() - $2::interval AND id <> ALL($3::int[]) RETURNING draft_id AS "draftId"`,
      [userId, STALE, [...inFlight]],
    );
    for (const { draftId } of dead.rows) await setDraft(client, userId, draftId, "approved");
    await client.query(
      `UPDATE gmail_sends SET status = 'uncertain',
         error = 'The app stopped while sending. The email may or may not have been sent.', updated_at = now()
       WHERE user_id = $1 AND status = 'sending' AND updated_at < now() - $2::interval AND id <> ALL($3::int[])`,
      [userId, STALE, [...inFlight]],
    );
  });
}

async function setDraft(client: pg.PoolClient, userId: number, draftId: number | null, status: "draft" | "approved" | "sent") {
  await client.query(
    `UPDATE email_drafts SET status = $3, version = version + 1, updated_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'sending'`,
    [draftId, userId, status],
  );
}

export class Refused extends Error {
  constructor(message: string, readonly status = 409, readonly repeat = false) {
    super(message);
  }
}

export type SendRequest = {
  version: number;
  sender: string; // what the confirmation screen showed
  recipient: string;
  repeat: boolean; // "yes, email this person again"
};

/** Checks every rule and records the attempt, all under one lock so two requests cannot both pass. */
function claim(pool: pg.Pool, config: GmailConfig, userId: number, draftId: number, request: SendRequest) {
  return transaction(pool, async (client) => {
    const connection = await client.query<{ email: string; status: string }>(
      "SELECT email, status FROM gmail_connections WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    const account = connection.rows[0];
    if (!account || account.status !== "active") throw new Refused("Connect your Gmail account first");

    const found = await client.query<{
      status: string; version: number; contactId: number | null;
      recipientName: string; recipientEmail: string; subject: string; body: string; followUpOf: number | null;
    }>(
      `SELECT status, version, contact_id AS "contactId", recipient_name AS "recipientName",
         recipient_email AS "recipientEmail", subject, body, follow_up_of AS "followUpOf"
       FROM email_drafts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [draftId, userId],
    );
    const draft = found.rows[0];
    if (!draft) throw new Refused("Draft not found", 404);
    if (draft.status === "sending") throw new Refused("This email is already being sent or needs your attention");
    if (draft.status !== "approved" || draft.version !== request.version || draft.contactId === null) {
      throw new Refused("Only the approved version you are looking at can be sent. Refresh and check it.");
    }
    if (account.email !== request.sender || draft.recipientEmail !== request.recipient) {
      throw new Refused("The sender or recipient changed. Check the details again.");
    }
    const problem = recipientProblem(draft.recipientEmail, config.simulated);
    if (problem) throw new Refused(problem, 400);
    if ((await usedToday(client, userId)) >= config.dailyLimit) {
      throw new Refused(`You reached the limit of ${config.dailyLimit} real emails in 24 hours`, 429);
    }
    // A follow-up is a deliberate second email, but only while the conversation still allows it.
    if (draft.followUpOf !== null) {
      const conversation = await findConversation(client, userId, draft.followUpOf);
      const reason = conversation ? blockedReason(conversation) : "Conversation not found";
      if (reason) throw new Refused(reason);
      if (conversation!.accountEmail !== account.email) throw new Refused("Connect the Gmail account that sent the original");
    } else if (!request.repeat) {
      const before = await client.query(
        `SELECT 1 FROM gmail_sends WHERE user_id = $1 AND lower(recipient_email) = lower($2)
           AND (status <> 'failed' OR resolved_by_user) LIMIT 1`,
        [userId, draft.recipientEmail],
      );
      if (before.rowCount) throw new Refused("You may already have emailed this person", 409, true);
    }
    await client.query(
      "UPDATE email_drafts SET status = 'sending', version = version + 1, updated_at = now() WHERE id = $1",
      [draftId],
    );
    const messageId = `<${randomUUID()}@outreachai.local>`;
    const inserted = await client.query<Send>(
      `INSERT INTO gmail_sends
         (user_id, draft_id, sender_email, recipient_name, recipient_email, subject, body, message_id, conversation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${columns}`,
      [userId, draftId, account.email, draft.recipientName, draft.recipientEmail, draft.subject, draft.body, messageId, draft.followUpOf],
    );
    return { ...inserted.rows[0]!, followUpOf: draft.followUpOf };
  });
}

/** Stores a result. A late real answer may replace 'uncertain', but never a settled state. */
function record(pool: pg.Pool, userId: number, attempt: Send, outcome: google.SendOutcome): Promise<Send> {
  return transaction(pool, async (client) => {
    const sent = outcome.status === "sent" ? outcome : null;
    const updated = await client.query<Send>(
      `UPDATE gmail_sends SET status = $3, gmail_message_id = $4, gmail_thread_id = $5, error = $6, updated_at = now(),
         sent_at = CASE WHEN $3 = 'sent' THEN now() END
       WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'sending', 'uncertain') RETURNING ${columns}`,
      [
        attempt.id,
        userId,
        outcome.status,
        sent?.messageId ?? null,
        sent?.threadId ?? null,
        outcome.status === "sent" ? null : outcome.error,
      ],
    );
    const row = updated.rows[0];
    if (!row) return (await client.query<Send>(`SELECT ${columns} FROM gmail_sends WHERE id = $1`, [attempt.id])).rows[0]!;
    if (row.status === "sent") {
      await setDraft(client, userId, row.draftId, "sent");
      // A new email restarts the reminder clock.
      await client.query(
        `UPDATE conversations SET postponed_until = NULL, dismissed_at = NULL, needs_check = true, change_seq = change_seq + 1
         WHERE id = (SELECT conversation_id FROM gmail_sends WHERE id = $1)`,
        [row.id],
      );
    }
    if (row.status === "failed") await setDraft(client, userId, row.draftId, "approved");
    return row;
  });
}

export async function sendDraft(
  pool: pg.Pool,
  config: GmailConfig,
  fetcher: google.Fetch,
  userId: number,
  draftId: number,
  request: SendRequest,
): Promise<Send> {
  const attempt = await claim(pool, config, userId, draftId, request);
  inFlight.add(attempt.id);
  try {
    return await deliver(pool, config, fetcher, userId, attempt);
  } finally {
    inFlight.delete(attempt.id);
  }
}

/** Anything that happened since approval that should keep a follow-up from going out. */
async function stopReason(pool: pg.Pool, attempt: Send, c: Conversation): Promise<string | null> {
  if (c.replyCount > 0 || c.bounced) return "They replied or the address bounced, so the follow-up was stopped.";
  const draft = await pool.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt" FROM email_drafts WHERE id = $1`, [
    attempt.draftId,
  ]);
  const since = draft.rows[0]!.createdAt;
  if (c.closedAt || (c.dismissedAt && c.dismissedAt > since)) return "You closed this conversation, so the follow-up was stopped.";
  if (c.manualOutboundAt && c.manualOutboundAt > since) return "You already wrote to them again, so the follow-up was stopped.";
  return null;
}

async function deliver(
  pool: pg.Pool,
  config: GmailConfig,
  fetcher: google.Fetch,
  userId: number,
  attempt: Send & { followUpOf: number | null },
): Promise<Send> {
  let token: string;
  let raw: string;
  let threadId: string | undefined;
  try {
    let inReplyTo: string | null = null;
    if (attempt.followUpOf !== null) {
      // Look once more: a reply may have arrived since the follow-up was approved.
      await checkNow(pool, config, fetcher, userId, attempt.followUpOf);
      const conversation = (await findConversation(pool, userId, attempt.followUpOf))!;
      const stop = await stopReason(pool, attempt, conversation);
      if (stop) throw new Refused(stop);
      threadId = conversation.threadId ?? undefined;
      inReplyTo = conversation.rfcMessageId;
    }
    token = await accessToken(pool, config, fetcher, userId, attempt.senderEmail);
    raw = buildRawMessage({
      from: attempt.senderEmail,
      to: attempt.recipientEmail,
      subject: attempt.subject,
      body: attempt.body,
      messageId: attempt.messageId,
      inReplyTo,
    });
  } catch (error) {
    // Gmail was not called, so this is definitely not sent.
    const known = error instanceof google.GoogleError || error instanceof ReadError || error instanceof Refused;
    const reason = known ? (error as Error).message : "Could not prepare the email.";
    const failed = await record(pool, userId, attempt, { status: "failed", error: `${reason} Nothing was sent.` });
    // The draft was locked while the reason was found, so drop it now.
    if (attempt.followUpOf !== null && error instanceof Refused) {
      await pool.query(
        `UPDATE email_drafts SET status = 'rejected', version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'approved'`,
        [attempt.draftId, userId],
      );
    }
    if (!known) throw error;
    return failed;
  }

  // If recovery already gave up on this attempt, do not send it.
  const started = await pool.query(
    "UPDATE gmail_sends SET status = 'sending', updated_at = now() WHERE id = $1 AND status = 'pending'",
    [attempt.id],
  );
  if (!started.rowCount) throw new Refused("This attempt expired before sending. Try again.");

  const outcome = await google.sendRaw(fetcher, token, raw, threadId);
  if (outcome.status === "failed" && outcome.authExpired) await expireAccessToken(pool, userId);
  return record(pool, userId, attempt, outcome);
}

/** The user checked their Sent folder and says what happened. */
export function resolveUncertain(pool: pg.Pool, userId: number, sendId: number, wasSent: boolean): Promise<Send | null> {
  return transaction(pool, async (client) => {
    const result = await client.query<Send>(
      `UPDATE gmail_sends SET status = $3, resolved_by_user = true, error = $4, updated_at = now(),
         sent_at = CASE WHEN $3 = 'sent' THEN created_at END
       WHERE id = $1 AND user_id = $2 AND status = 'uncertain' RETURNING ${columns}`,
      [sendId, userId, wasSent ? "sent" : "failed", wasSent ? null : "You confirmed it was not sent."],
    );
    const row = result.rows[0];
    if (!row) return null;
    // After an unclear send the email must be read and approved again.
    await setDraft(client, userId, row.draftId, wasSent ? "sent" : "draft");
    return row;
  });
}
