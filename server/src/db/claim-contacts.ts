import type pg from "pg";

/** Moves ownerless Phase 1 contacts to a user. Ones they already have stay parked. */
export async function claimContacts(pool: pg.Pool, userId: number): Promise<number> {
  const result = await pool.query(
    `WITH moved AS (
       INSERT INTO contacts (user_id, name, email, company, role, created_at)
       SELECT $1, name, email, company, role, created_at FROM unclaimed_contacts
       ON CONFLICT (user_id, email) DO NOTHING
       RETURNING email
     )
     DELETE FROM unclaimed_contacts WHERE email IN (SELECT email FROM moved)`,
    [userId],
  );
  return result.rowCount ?? 0;
}
