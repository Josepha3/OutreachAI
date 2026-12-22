import type pg from "pg";
import type { Contact, NewContact } from "./schema.js";

const columns = `id, name, email, company, role, created_at AS "createdAt"`;

export async function listContacts(pool: pg.Pool): Promise<Contact[]> {
  const result = await pool.query<Contact>(`SELECT ${columns} FROM contacts ORDER BY id DESC`);
  return result.rows;
}

/** Returns null when a contact with this email already exists. */
export async function createContact(pool: pg.Pool, contact: NewContact): Promise<Contact | null> {
  const result = await pool.query<Contact>(
    `INSERT INTO contacts (name, email, company, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING ${columns}`,
    [contact.name, contact.email, contact.company, contact.role],
  );
  return result.rows[0] ?? null;
}

export async function deleteContact(pool: pg.Pool, id: number): Promise<boolean> {
  const result = await pool.query("DELETE FROM contacts WHERE id = $1", [id]);
  return result.rowCount === 1;
}
