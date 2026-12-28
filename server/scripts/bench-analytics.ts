/**
 * npm run analytics:bench                      1,000, 10,000 and 100,000 synthetic conversations
 * npm run analytics:bench -- --sizes 1000      choose sizes
 * npm run analytics:bench -- --explain         also print the query plan for the largest size
 *
 * All data is generated here, in the test database, and deleted afterwards. It is not real usage.
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { cpus, platform, release, totalmem } from "node:os";
import { ANALYTICS_SQL, analyticsParams, getAnalytics, type Range } from "../src/analytics/query.js";
import { createApp } from "../src/app.js";
import { createSession, createUser } from "../src/auth/repository.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test");
const flag = process.argv.indexOf("--sizes");
const sizes = flag < 0 ? [1000, 10_000, 100_000] : String(process.argv[flag + 1]).split(",").map(Number);
if (!sizes.every((n) => Number.isInteger(n) && n > 0 && n <= 500_000)) throw new Error("--sizes needs numbers, e.g. 1000,10000");
const RUNS = 30;

const pool = createPool(url);

/** One contact, sent draft, conversation and first email per record; 40% followed up once, 25% replied. */
// The test database is emptied before and after each size.
async function generate(userId: number, size: number) {
  const tag = randomUUID().slice(0, 8);
  const me = "bench@bench.example";
  await pool.query(
    `INSERT INTO contacts (user_id, name, email, company, role, created_at)
     SELECT $1, 'Person ' || i, $3 || i || '@bench.example', 'Company ' || (i % 50), 'Engineer',
            now() - ((i % 365) + 3) * interval '1 day'
     FROM generate_series(1, $2::int) i`,
    [userId, size, tag],
  );
  await pool.query(
    `INSERT INTO conversations (user_id, account_email, thread_id, contact_id, recipient_name, recipient_email, company,
       subject, needs_check, checked_at, created_at)
     SELECT user_id, $2, 't-' || id, id, name, email, company, 'Synthetic', false,
            CASE WHEN id % 10 = 0 THEN NULL ELSE now() END, created_at
     FROM contacts WHERE user_id = $1`,
    [userId, me],
  );
  await pool.query(
    `INSERT INTO email_drafts (user_id, contact_id, recipient_name, recipient_email, purpose, subject, body, status)
     SELECT user_id, id, name, email, 'internship', 'Synthetic', 'Synthetic', 'sent' FROM contacts WHERE user_id = $1`,
    [userId],
  );
  for (const [n, filter] of [[1, "true"], [2, "c.id % 5 < 2"]] as const) {
    await pool.query(
      `INSERT INTO gmail_sends (user_id, sender_email, recipient_name, recipient_email, subject, body, message_id,
         status, gmail_message_id, gmail_thread_id, sent_at, created_at, conversation_id)
       SELECT c.user_id, $2, c.recipient_name, c.recipient_email, 'Synthetic', 'Synthetic', '<' || c.id || '-${n}@bench.example>',
              'sent', 'm-${n}-' || c.id, c.thread_id, at, at, c.id
       FROM conversations c, LATERAL (SELECT c.created_at + (${n} - 1) * interval '1 day' AS at) x
       WHERE c.user_id = $1 AND ${filter}`,
      [userId, me],
    );
  }
  await pool.query(
    `INSERT INTO replies (user_id, conversation_id, gmail_message_id, from_email, kind, received_at)
     SELECT user_id, id, 'r-' || id, recipient_email, CASE WHEN id % 40 = 1 THEN 'bounce' ELSE 'reply' END,
            created_at + interval '2 days'
     FROM conversations WHERE user_id = $1 AND id % 4 = 1`,
    [userId],
  );
  await pool.query("ANALYZE");
}

const percentile = (sorted: number[], p: number) => sorted[Math.ceil((p / 100) * sorted.length) - 1]!;

async function time(run: () => Promise<unknown>) {
  for (let i = 0; i < 2; i += 1) await run(); // warm the cache
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    const start = performance.now();
    await run();
    ms.push(performance.now() - start);
  }
  ms.sort((a, b) => a - b);
  return `${percentile(ms, 50).toFixed(1)} | ${percentile(ms, 95).toFixed(1)}`;
}

const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const ranges: [string, Range, string][] = [
  ["Last 90 days", { from: day(89), to: day(0), timeZone: "America/New_York" }, `from=${day(89)}&to=${day(0)}&tz=America/New_York`],
  ["All time", { from: null, to: null, timeZone: "UTC" }, "tz=UTC"],
];

try {
  await migrate(pool);
  await pool.query("TRUNCATE users CASCADE");
  const postgres = (await pool.query<{ server_version: string }>("SHOW server_version")).rows[0]!.server_version;
  console.log(`Node ${process.version}, PostgreSQL ${postgres}, ${platform()} ${release()}, ${cpus()[0]?.model} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM`);
  console.log(`Synthetic data, one user. ${RUNS} timed requests per cell after 2 warm-up requests.\n`);
  console.log("| Conversations | Emails | Range | Query median ms | Query p95 ms | API median ms | API p95 ms |");
  console.log("|---|---|---|---|---|---|---|");
  for (const size of sizes) {
    // Deleting 100,000 rows one cascade at a time takes many minutes, so the test database is emptied instead.
    const user = (await createUser(pool, `bench-${randomUUID()}@bench.example`, "no-login"))!;
    try {
      await generate(user.id, size);
      const emails = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM gmail_sends WHERE user_id = $1", [user.id])).rows[0]!.n;
      const cookie = `outreach_session=${await createSession(pool, user.id)}`;
      for (const [label, range, search] of ranges) {
        const query = await time(() => getAnalytics(pool, user.id, range));
        // A new app for each cell, so the rate limit does not interfere.
        const server = createApp(pool).listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/analytics?${search}`;
        const api = await time(async () => {
          const response = await fetch(address, { headers: { cookie } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          await response.json();
        });
        server.closeAllConnections();
        server.close();
        console.log(`| ${size} | ${emails} | ${label} | ${query} | ${api} |`);
      }
      if (process.argv.includes("--explain") && size === sizes.at(-1)) {
        const client = await pool.connect();
        await client.query("SET jit = off"); // as the app runs it
        const plan = await client.query(`EXPLAIN (ANALYZE, BUFFERS) ${ANALYTICS_SQL}`, await analyticsParams(pool, user.id, ranges[1]![1]));
        client.release(true);
        console.log(plan.rows.map((row) => row["QUERY PLAN"]).join("\n"));
      }
    } finally {
      await pool.query("TRUNCATE users CASCADE");
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
