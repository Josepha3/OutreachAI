import { readFile } from "node:fs/promises";
import type pg from "pg";

/** Creates the tables. Safe to run more than once. */
export async function migrate(pool: pg.Pool): Promise<void> {
  const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}
