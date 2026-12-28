import type pg from "pg";

export const DEFAULT_INTERVAL_DAYS = 7;
export const MAX_FOLLOW_UPS = 2;

export type Status = "uncertain" | "closed" | "replied" | "bounced" | "follow_up_drafted" | "follow_up_due" | "awaiting_reply";

type Row = {
  id: number;
  accountEmail: string;
  threadId: string | null;
  contactId: number | null;
  recipientName: string;
  recipientEmail: string;
  company: string;
  subject: string;
  rfcMessageId: string | null;
  unavailable: boolean;
  checkedAt: Date | null;
  manualOutboundAt: Date | null;
  closedAt: Date | null;
  dismissedAt: Date | null;
  postponedUntil: Date | null;
  sentAt: Date | null;
  sentCount: number;
  uncertain: boolean;
  replyCount: number;
  lastReplyAt: Date | null;
  bounced: boolean;
  autoCount: number;
  followUpDraftId: number | null;
};

export type Conversation = Row & { status: Status; dueAt: Date | null; followUpsSent: number };

/** The one place status is decided. Earlier rules win, so states cannot conflict. */
export function derive(row: Row, intervalDays: number, now = new Date()): Conversation {
  const followUpsSent = Math.max(0, row.sentCount - 1);
  const settled = row.uncertain || row.closedAt || row.replyCount > 0 || row.bounced;
  let dueAt: Date | null = null;
  if (!settled && row.threadId && !row.unavailable && row.sentAt && !row.dismissedAt && followUpsSent < MAX_FOLLOW_UPS) {
    const lastOut = Math.max(row.sentAt.getTime(), row.manualOutboundAt?.getTime() ?? 0);
    dueAt = row.postponedUntil ?? new Date(lastOut + intervalDays * 86_400_000);
  }
  const status: Status = row.uncertain
    ? "uncertain"
    : row.closedAt
      ? "closed"
      : row.replyCount > 0
        ? "replied"
        : row.bounced
          ? "bounced"
          : row.followUpDraftId !== null
            ? "follow_up_drafted"
            : dueAt && dueAt <= now
              ? "follow_up_due"
              : "awaiting_reply";
  return { ...row, status, dueAt, followUpsSent };
}

export async function getInterval(db: pg.Pool | pg.PoolClient, userId: number): Promise<number> {
  const result = await db.query<{ days: number }>("SELECT interval_days AS days FROM follow_up_settings WHERE user_id = $1", [userId]);
  return result.rows[0]?.days ?? DEFAULT_INTERVAL_DAYS;
}

export async function setInterval(pool: pg.Pool, userId: number, days: number) {
  await pool.query(
    `INSERT INTO follow_up_settings (user_id, interval_days) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET interval_days = EXCLUDED.interval_days`,
    [userId, days],
  );
}

// Conversations whose every attempt failed are not outreach and are left out.
export async function listConversations(db: pg.Pool | pg.PoolClient, userId: number, id?: number): Promise<Conversation[]> {
  const result = await db.query<Row>(
    `SELECT c.id, c.account_email AS "accountEmail", c.thread_id AS "threadId", c.contact_id AS "contactId",
       c.recipient_name AS "recipientName", c.recipient_email AS "recipientEmail", c.company, c.subject,
       c.rfc_message_id AS "rfcMessageId", c.unavailable, c.checked_at AS "checkedAt",
       c.manual_outbound_at AS "manualOutboundAt", c.closed_at AS "closedAt", c.dismissed_at AS "dismissedAt",
       c.postponed_until AS "postponedUntil", s.sent_at AS "sentAt", s.sent_count AS "sentCount", s.uncertain,
       coalesce(r.replies, 0) AS "replyCount", r.last_reply AS "lastReplyAt", coalesce(r.bounced, false) AS bounced,
       coalesce(r.autos, 0) AS "autoCount", d.id AS "followUpDraftId"
     FROM conversations c
     JOIN (SELECT conversation_id,
             max(sent_at) FILTER (WHERE status = 'sent') AS sent_at,
             count(*) FILTER (WHERE status = 'sent')::int AS sent_count,
             bool_or(status IN ('pending', 'sending', 'uncertain')) AS uncertain
           FROM gmail_sends WHERE user_id = $1 AND status <> 'failed' GROUP BY conversation_id) s ON s.conversation_id = c.id
     LEFT JOIN (SELECT conversation_id,
             count(*) FILTER (WHERE kind = 'reply')::int AS replies,
             max(received_at) FILTER (WHERE kind = 'reply') AS last_reply,
             bool_or(kind = 'bounce') AS bounced,
             count(*) FILTER (WHERE kind = 'auto')::int AS autos
           FROM replies WHERE user_id = $1 GROUP BY conversation_id) r ON r.conversation_id = c.id
     LEFT JOIN email_drafts d ON d.follow_up_of = c.id AND d.status IN ('draft', 'approved')
     WHERE c.user_id = $1 AND ($2::int IS NULL OR c.id = $2)
     ORDER BY s.sent_at DESC NULLS FIRST, c.id DESC LIMIT 2000`,
    [userId, id ?? null],
  );
  const days = await getInterval(db, userId);
  return result.rows.map((row) => derive(row, days));
}

export async function findConversation(db: pg.Pool | pg.PoolClient, userId: number, id: number) {
  return (await listConversations(db, userId, id))[0] ?? null;
}

export async function conversationDetail(pool: pg.Pool, userId: number, id: number) {
  const sends = await pool.query(
    `SELECT id, subject, body, status, coalesce(sent_at, created_at) AS "at" FROM gmail_sends
     WHERE user_id = $1 AND conversation_id = $2 AND status <> 'failed' ORDER BY id`,
    [userId, id],
  );
  const replies = await pool.query(
    `SELECT id, from_email AS "fromEmail", from_name AS "fromName", kind, received_at AS "at" FROM replies
     WHERE user_id = $1 AND conversation_id = $2 ORDER BY received_at, id`,
    [userId, id],
  );
  return { emails: sends.rows, replies: replies.rows };
}

export type Action = "close" | "reopen" | "dismiss" | "restore" | "postpone";

export async function applyAction(pool: pg.Pool, userId: number, id: number, action: Action, days: number) {
  const changes: Record<Action, string> = {
    close: "closed_at = now()",
    reopen: "closed_at = NULL",
    dismiss: "dismissed_at = now(), postponed_until = NULL",
    restore: "dismissed_at = NULL",
    postpone: "postponed_until = now() + make_interval(days => $3), dismissed_at = NULL",
  };
  await pool.query(`UPDATE conversations SET ${changes[action]} WHERE id = $1 AND user_id = $2`,
    action === "postpone" ? [id, userId, days] : [id, userId]);
  if (action === "close" || action === "dismiss") {
    await pool.query(
      `UPDATE email_drafts SET status = 'rejected', version = version + 1, updated_at = now()
       WHERE follow_up_of = $1 AND user_id = $2 AND status IN ('draft', 'approved')`,
      [id, userId],
    );
  }
}
