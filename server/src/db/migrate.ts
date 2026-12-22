import { readdir, readFile } from "node:fs/promises";
import type pg from "pg";
import { transaction } from "./transaction.js";

const folder = new URL("./migrations/", import.meta.url);

/** Applies each migration file once, in name order. Safe to run repeatedly. */
export async function migrate(pool: pg.Pool): Promise<string[]> {
  const files = (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort();

  return transaction(pool, async (client) => {
    // Only one process may migrate at a time. The lock ends with the transaction.
    await client.query("SELECT pg_advisory_xact_lock(727001)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
    const done = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
    const applied = new Set(done.rows.map((row) => row.name));

    const pending = files.filter((file) => !applied.has(file));
    for (const file of pending) {
      await client.query(await readFile(new URL(file, folder), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    }
    return pending;
  });
}
