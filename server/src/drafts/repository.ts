import type pg from "pg";
import { transaction } from "../db/transaction.js";
import type { Purpose } from "./generate.js";

export type Status = "draft" | "approved" | "rejected" | "sending" | "sent";
export type Draft = {
  id: number;
  contactId: number | null;
  recipientName: string;
  recipientEmail: string;
  purpose: Purpose;
  subject: string;
  body: string;
  status: Status;
  version: number;
  followUpOf: number | null;
};

const columns = `id, contact_id AS "contactId", recipient_name AS "recipientName",
  recipient_email AS "recipientEmail", purpose, subject, body, status, version, follow_up_of AS "followUpOf"`;

// Every statement filters on user_id.
export async function listDrafts(pool: pg.Pool, userId: number): Promise<Draft[]> {
  const sql = `SELECT ${columns} FROM email_drafts WHERE user_id = $1 ORDER BY id DESC LIMIT 500`;
  return (await pool.query<Draft>(sql, [userId])).rows;
}

export async function findDraft(pool: pg.Pool, userId: number, id: number): Promise<Draft | null> {
  const sql = `SELECT ${columns} FROM email_drafts WHERE id = $1 AND user_id = $2`;
  return (await pool.query<Draft>(sql, [id, userId])).rows[0] ?? null;
}

export async function findOpenDraft(pool: pg.Pool, userId: number, contactId: number): Promise<Draft | null> {
  const sql = `SELECT ${columns} FROM email_drafts
    WHERE user_id = $1 AND contact_id = $2 AND status IN ('draft', 'approved', 'sending')`;
  return (await pool.query<Draft>(sql, [userId, contactId])).rows[0] ?? null;
}

export async function findContact(pool: pg.Pool, userId: number, id: number) {
  const sql = "SELECT id, name, email, company, role FROM contacts WHERE id = $1 AND user_id = $2";
  const result = await pool.query<{ id: number; name: string; email: string; company: string; role: string }>(sql, [id, userId]);
  return result.rows[0] ?? null;
}

/** Returns null if an open draft appeared meanwhile or the contact was deleted. */
export async function insertDraft(
  pool: pg.Pool,
  userId: number,
  contactId: number,
  purpose: Purpose,
  subject: string,
  body: string,
): Promise<Draft | null> {
  const result = await pool.query<Draft>(
    `INSERT INTO email_drafts (user_id, contact_id, recipient_name, recipient_email, purpose, subject, body)
     SELECT user_id, id, name, email, $3, $4, $5 FROM contacts WHERE id = $2 AND user_id = $1
     ON CONFLICT (user_id, contact_id) WHERE status IN ('draft', 'approved', 'sending') DO NOTHING
     RETURNING ${columns}`,
    [userId, contactId, purpose, subject, body],
  );
  return result.rows[0] ?? null;
}

/**
 * The state machine. Each change names the version the user saw and the states it may start
 * from, so a stale tab or a slow generation cannot overwrite or approve newer text.
 */
async function change(
  pool: pg.Pool,
  set: string,
  from: Status[],
  userId: number,
  id: number,
  version: number,
  values: unknown[] = [],
  needsContact = false,
): Promise<Draft | null> {
  const result = await pool.query<Draft>(
    `UPDATE email_drafts SET ${set}, version = version + 1, updated_at = now()
     WHERE id = $1 AND user_id = $2 AND version = $3 AND status = ANY($4)
       AND ($5::boolean IS FALSE OR contact_id IS NOT NULL) RETURNING ${columns}`,
    [id, userId, version, from, needsContact, ...values],
  );
  return result.rows[0] ?? null;
}

// New text always returns to 'draft', so it must be approved again.
export const replaceText = (pool: pg.Pool, userId: number, id: number, version: number, subject: string, body: string) =>
  change(pool, "subject = $6, body = $7, status = 'draft'", ["draft", "approved", "rejected"], userId, id, version, [subject, body]);

export const approve = (pool: pg.Pool, userId: number, id: number, version: number) =>
  change(pool, "status = 'approved'", ["draft"], userId, id, version, [], true);

export const reject = (pool: pg.Pool, userId: number, id: number, version: number) =>
  change(pool, "status = 'rejected'", ["draft", "approved"], userId, id, version);

/** Marks as sent and files the message together, or does neither. */
export function simulateSend(pool: pg.Pool, userId: number, id: number, version: number): Promise<Draft | null> {
  return transaction(pool, async (client) => {
    const result = await client.query<Draft>(
      `UPDATE email_drafts SET status = 'sent', version = version + 1, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND version = $3 AND status = 'approved' AND contact_id IS NOT NULL
         AND follow_up_of IS NULL
       RETURNING ${columns}`,
      [id, userId, version],
    );
    const draft = result.rows[0];
    if (!draft) return null;
    await client.query(
      `INSERT INTO sent_messages (user_id, draft_id, recipient_name, recipient_email, subject, body)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, draft.id, draft.recipientName, draft.recipientEmail, draft.subject, draft.body],
    );
    return draft;
  });
}

/** Sent drafts are history and stay. */
export async function removeDraft(pool: pg.Pool, userId: number, id: number, version: number): Promise<boolean> {
  const result = await pool.query(
    "DELETE FROM email_drafts WHERE id = $1 AND user_id = $2 AND version = $3 AND status NOT IN ('sending', 'sent')",
    [id, userId, version],
  );
  return result.rowCount === 1;
}

export async function listSent(pool: pg.Pool, userId: number) {
  const result = await pool.query(
    `SELECT id, recipient_name AS "recipientName", recipient_email AS "recipientEmail", subject, body,
            mode, sent_at AS "sentAt" FROM sent_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 200`,
    [userId],
  );
  return result.rows;
}

export async function getSenderName(pool: pg.Pool, userId: number): Promise<string> {
  const result = await pool.query<{ name: string }>("SELECT name FROM sender_settings WHERE user_id = $1", [userId]);
  return result.rows[0]?.name ?? "";
}

export async function saveSenderName(pool: pg.Pool, userId: number, name: string): Promise<void> {
  await pool.query(
    "INSERT INTO sender_settings (user_id, name) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name",
    [userId, name],
  );
}

export async function selectedContacts(pool: pg.Pool, userId: number) {
  const result = await pool.query<{ id: number; name: string; role: string; company: string }>(
    `SELECT c.id, c.name, c.role, c.company FROM contact_selections s
     JOIN contacts c ON c.id = s.contact_id WHERE c.user_id = $1 ORDER BY c.name, c.id`,
    [userId],
  );
  return result.rows;
}
