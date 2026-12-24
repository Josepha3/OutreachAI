import type pg from "pg";
import type { Profile } from "./schema.js";

export type Resume = { filename: string; profile: Profile; updatedAt: string };

const columns = `filename, profile, updated_at AS "updatedAt"`;

export async function getResume(pool: pg.Pool, userId: number): Promise<Resume | null> {
  const result = await pool.query<Resume>(`SELECT ${columns} FROM resumes WHERE user_id = $1`, [userId]);
  return result.rows[0] ?? null;
}

export async function saveResume(pool: pg.Pool, userId: number, filename: string, profile: Profile): Promise<Resume> {
  const result = await pool.query<Resume>(
    `INSERT INTO resumes (user_id, filename, profile) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET filename = EXCLUDED.filename, profile = EXCLUDED.profile, updated_at = now()
     RETURNING ${columns}`,
    [userId, filename, JSON.stringify(profile)],
  );
  return result.rows[0]!;
}

export async function deleteResume(pool: pg.Pool, userId: number): Promise<void> {
  await pool.query("DELETE FROM resumes WHERE user_id = $1", [userId]);
}
