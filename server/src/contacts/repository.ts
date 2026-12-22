import type pg from "pg";
import type { Contact, NewContact } from "./schema.js";

const columns = `id, name, email, company, role, created_at AS "createdAt"`;

// Every query is scoped by userId, so one user can never reach another's rows.
export async function listContacts(pool: pg.Pool, userId: number): Promise<Contact[]> {
  const result = await pool.query<Contact>(
    `SELECT ${columns} FROM contacts WHERE user_id = $1 ORDER BY id DESC`,
    [userId],
  );
  return result.rows;
}

/** Returns null when this user already has a contact with this email. */
export async function createContact(pool: pg.Pool, userId: number, contact: NewContact): Promise<Contact | null> {
  const result = await pool.query<Contact>(
    `INSERT INTO contacts (user_id, name, email, company, role)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, email) DO NOTHING
     RETURNING ${columns}`,
    [userId, contact.name, contact.email, contact.company, contact.role],
  );
  return result.rows[0] ?? null;
}

export async function deleteContact(pool: pg.Pool, userId: number, id: number): Promise<boolean> {
  const result = await pool.query("DELETE FROM contacts WHERE id = $1 AND user_id = $2", [id, userId]);
  return result.rowCount === 1;
}
