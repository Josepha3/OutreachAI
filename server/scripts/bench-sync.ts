/**
 * npm run sync:bench                    100, 500 and 1,000 synthetic conversations
 * npm run sync:bench -- --latency 100   adds 100 ms to every simulated Gmail request
 *
 * Gmail is an in-memory fake: nothing leaves this computer and no email is sent.
 * It measures this app's own work (database and parsing), not Google. Uses the test database.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { cpus, platform, release, totalmem } from "node:os";
import { createUser } from "../src/auth/repository.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { SEND_SCOPE, TRACK_SCOPE, type GmailConfig } from "../src/gmail/config.js";
import { encrypt } from "../src/gmail/crypto.js";
import { listConversations } from "../src/tracking/repository.js";
import { adoptSends, syncUser } from "../src/tracking/sync.js";
import { FakeGmail } from "../test/fake-gmail.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test");
const flag = process.argv.indexOf("--latency");
const latency = flag < 0 ? 0 : Number(process.argv[flag + 1]);
if (!Number.isFinite(latency) || latency < 0) throw new Error("--latency needs a number of milliseconds");

const pool = createPool(url);
const config: GmailConfig = { clientId: "test-client", clientSecret: "s", redirectUri: "", key: randomBytes(32), dailyLimit: 20 };
// Gmail quota units per request: https://developers.google.com/workspace/gmail/api/reference/quota
const units = (path: string) => (path.startsWith("/threads/") ? 40 : path === "/history" ? 2 : path === "/profile" ? 1 : 20);

async function setUp(size: number) {
  const user = (await createUser(pool, `bench-${randomUUID()}@bench.example`, "no-login"))!;
  const google = new FakeGmail([SEND_SCOPE, TRACK_SCOPE]);
  const me = google.account.email;
  await pool.query(
    `INSERT INTO gmail_connections (user_id, google_sub, email, refresh_token_enc, access_token_enc, access_expires_at, can_track)
     VALUES ($1, 'bench', $2, $3, $4, now() + interval '1 day', true)`,
    [user.id, me, encrypt(config.key, "r", `gmail:${user.id}:refresh`), encrypt(config.key, "a", `gmail:${user.id}:access`)],
  );
  for (let i = 0; i < size; i += 1) {
    const sent = google.add(`thread-${i}`, me, { "Message-ID": `<${i}@bench.example>` }, ["SENT"]);
    await pool.query(
      `INSERT INTO gmail_sends (user_id, sender_email, recipient_name, recipient_email, subject, body, message_id,
         status, gmail_message_id, gmail_thread_id, sent_at)
       VALUES ($1, $2, $3, $4, 'Synthetic', 'Synthetic', $5, 'sent', $6, $7, now() - interval '9 days')`,
      [user.id, me, `Person ${i}`, `person${i}@bench.example`, `<${randomUUID()}@bench.example>`, sent.id, sent.threadId],
    );
  }
  const fetcher = (async (input: string, init?: RequestInit) => {
    if (latency) await new Promise((done) => setTimeout(done, latency));
    return google.fetch(input, init);
  }) as typeof fetch;
  return { userId: user.id, google, fetcher };
}

/** Repeats the manual-sync operation until nothing is left, as a user with a large history would. */
async function measure(label: string, t: Awaited<ReturnType<typeof setUp>>) {
  t.google.reads = [];
  let checked = 0;
  let found = 0;
  let runs = 0;
  const start = performance.now();
  for (;;) {
    const result = await syncUser(pool, config, t.fetcher, t.userId);
    runs += 1;
    checked += result.checked;
    found += result.newReplies;
    if (result.error || result.status === "busy" || result.status === "off") throw new Error(result.error ?? result.status);
    if (!result.remaining) break;
  }
  const ms = performance.now() - start;
  const cost = t.google.reads.reduce((sum, path) => sum + units(path), 0);
  const rate = checked ? Math.round(checked / (ms / 1000)) : "-";
  console.log(`| ${label} | ${runs} | ${checked} | ${found} | ${ms.toFixed(0)} | ${rate} | ${t.google.reads.length} | ${cost} |`);
  return found;
}

try {
  await migrate(pool);
  console.log(`Node ${process.version}, ${platform()} ${release()}, ${cpus()[0]?.model} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM`);
  console.log(`Simulated Gmail latency: ${latency} ms per request. One run checks at most 100 threads.`);
  for (const size of [100, 500, 1000]) {
    const t = await setUp(size);
    try {
      console.log(`\n${size} conversations\n`);
      console.log("| Scenario | Sync runs | Threads checked | New replies | ms | Threads/s | Gmail requests | Quota units |");
      console.log("|---|---|---|---|---|---|---|---|");
      await measure("First sync", t);
      await measure("Nothing changed", t);
      for (let i = 0; i < size; i += 10) t.google.receive(`thread-${i}`, `person${i}@bench.example`);
      const found = await measure("10% replied (incremental)", t);
      t.google.historyExpired = true;
      const again = await measure("Full resync (history expired)", t);
      const stored = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM replies WHERE user_id = $1", [t.userId])).rows[0]!.n;
      const start = performance.now();
      await adoptSends(pool, t.userId);
      const due = (await listConversations(pool, t.userId)).filter((c) => c.status === "follow_up_due").length;
      console.log(`\nFollow-up eligibility: ${due} due, found in ${(performance.now() - start).toFixed(0)} ms.`);
      console.log(`Replies expected ${Math.ceil(size / 10)}, found ${found}, stored ${stored}, duplicates from resync ${again}.`);
    } finally {
      await pool.query("DELETE FROM users WHERE id = $1", [t.userId]);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
