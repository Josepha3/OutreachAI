import type pg from "pg";
import { transaction } from "../db/transaction.js";
import type { Scorable } from "./score.js";

export const MAX_RANKED = 2000;
export type CachedContact = Scorable & { contentHash: string | null; embedding: number[] | null };

/** The user's newest contacts with any cached embedding. The join keeps the cache private too. */
export async function contactsWithCache(pool: pg.Pool, userId: number) {
  const result = await pool.query<CachedContact & { total: number }>(
    `SELECT c.id, c.name, c.email, c.company, c.role, e.content_hash AS "contentHash", e.embedding,
            count(*) OVER ()::int AS total
     FROM contacts c LEFT JOIN contact_embeddings e ON e.contact_id = c.id
     WHERE c.user_id = $1 ORDER BY c.id DESC LIMIT $2`,
    [userId, MAX_RANKED],
  );
  return { contacts: result.rows, total: result.rows[0]?.total ?? 0 };
}

/** One statement. Contacts deleted in the meantime, or owned by someone else, are skipped. */
export async function saveEmbeddings(
  pool: pg.Pool,
  userId: number,
  rows: { id: number; hash: string; embedding: number[] }[],
): Promise<void> {
  if (rows.length === 0) return;
  await pool.query(
    `INSERT INTO contact_embeddings (contact_id, content_hash, embedding)
     SELECT c.id, r.hash, ARRAY(SELECT jsonb_array_elements_text(r.embedding)::real)
     FROM jsonb_to_recordset($2::jsonb) AS r(id int, hash text, embedding jsonb)
     JOIN contacts c ON c.id = r.id AND c.user_id = $1
     ORDER BY c.id
     FOR KEY SHARE OF c
     ON CONFLICT (contact_id) DO UPDATE SET content_hash = EXCLUDED.content_hash, embedding = EXCLUDED.embedding`,
    [userId, JSON.stringify(rows)],
  );
}

export async function getGoal(pool: pg.Pool, userId: number): Promise<string> {
  const result = await pool.query<{ goal: string }>("SELECT goal FROM outreach_goals WHERE user_id = $1", [userId]);
  return result.rows[0]?.goal ?? "";
}

export async function saveGoal(pool: pg.Pool, userId: number, goal: string): Promise<void> {
  await pool.query(
    `INSERT INTO outreach_goals (user_id, goal) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET goal = EXCLUDED.goal, updated_at = now()`,
    [userId, goal],
  );
}

export async function getSelection(pool: pg.Pool, userId: number): Promise<number[]> {
  const result = await pool.query<{ id: number }>(
    `SELECT s.contact_id AS id FROM contact_selections s
     JOIN contacts c ON c.id = s.contact_id WHERE c.user_id = $1 ORDER BY s.contact_id`,
    [userId],
  );
  return result.rows.map((row) => row.id);
}

/** Replaces the selection. Ids the user does not own are ignored. */
export async function saveSelection(pool: pg.Pool, userId: number, ids: number[]): Promise<number[]> {
  await transaction(pool, async (client) => {
    // Two saves by the same user run one after the other.
    await client.query("SELECT pg_advisory_xact_lock(727005, $1)", [userId]);
    await client.query(
      "DELETE FROM contact_selections s USING contacts c WHERE c.id = s.contact_id AND c.user_id = $1",
      [userId],
    );
    await client.query(
      `INSERT INTO contact_selections (contact_id)
       SELECT id FROM contacts WHERE user_id = $1 AND id = ANY($2::int[]) ORDER BY id FOR KEY SHARE`,
      [userId, ids],
    );
  });
  return getSelection(pool, userId);
}
