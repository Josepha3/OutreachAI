import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

export type User = { id: number; email: string };

export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// Only a hash of the token is stored: a leaked table cannot be replayed as cookies.
const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Returns null when the email is taken. */
export async function createUser(pool: pg.Pool, email: string, passwordHash: string): Promise<User | null> {
  const result = await pool.query<User>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id, email`,
    [email, passwordHash],
  );
  return result.rows[0] ?? null;
}

export async function findUserByEmail(pool: pg.Pool, email: string) {
  const result = await pool.query<User & { passwordHash: string }>(
    `SELECT id, email, password_hash AS "passwordHash" FROM users WHERE email = $1`,
    [email],
  );
  return result.rows[0] ?? null;
}

export async function createSession(pool: pg.Pool, userId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query("DELETE FROM sessions WHERE expires_at <= now()");
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token),
    userId,
    new Date(Date.now() + SESSION_MS),
  ]);
  return token;
}

export async function findSessionUser(pool: pg.Pool, token: string): Promise<User | null> {
  const result = await pool.query<User>(
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  return result.rows[0] ?? null;
}

export async function deleteSession(pool: pg.Pool, token: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}
