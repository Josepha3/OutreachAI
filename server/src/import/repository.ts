import type pg from "pg";
import type { NewContact } from "../contacts/schema.js";

export async function findExistingEmails(pool: pg.Pool, userId: number, emails: string[]): Promise<Set<string>> {
  const result = await pool.query<{ email: string }>(
    "SELECT email FROM contacts WHERE user_id = $1 AND email = ANY($2::text[])",
    [userId, emails],
  );
  return new Set(result.rows.map((row) => row.email));
}

/**
 * One statement, so it is atomic: every new contact is saved, or none is.
 * Emails the user already has are skipped. Returns the emails inserted.
 */
export async function insertContacts(pool: pg.Pool, userId: number, contacts: NewContact[]): Promise<Set<string>> {
  // A fixed order stops two overlapping imports from deadlocking each other.
  const sorted = [...contacts].sort((a, b) => (a.email < b.email ? -1 : 1));
  const result = await pool.query<{ email: string }>(
    `INSERT INTO contacts (user_id, name, email, company, role)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])
     ON CONFLICT (user_id, email) DO NOTHING
     RETURNING email`,
    [
      userId,
      sorted.map((c) => c.name),
      sorted.map((c) => c.email),
      sorted.map((c) => c.company),
      sorted.map((c) => c.role),
    ],
  );
  return new Set(result.rows.map((row) => row.email));
}
