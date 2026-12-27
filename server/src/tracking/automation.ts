import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import type { Gmail } from "../gmail/routes.js";
import { recoverStale } from "../gmail/sending.js";
import { listConversations } from "./repository.js";
import { adoptSends, syncUser } from "./sync.js";

/** Scheduled jobs for n8n. It can only start them; it sees counts, never mail or tokens. */

const runSchema = z.object({ job: z.enum(["sync", "follow_ups"]), runKey: z.string().regex(/^[\w.:-]{1,100}$/) });
type Job = z.infer<typeof runSchema>["job"];
type Outcome = { status: "succeeded" | "partial" | "failed"; summary: Record<string, number> };

const digest = (value: string) => createHash("sha256").update(value).digest();

async function syncAll(pool: pg.Pool, gmail: Gmail): Promise<Outcome> {
  const summary = { users: 0, checked: 0, newReplies: 0, remaining: 0, problems: 0 };
  if (gmail.config) {
    const users = await pool.query<{ id: number }>(
      "SELECT user_id AS id FROM gmail_connections WHERE can_track AND status = 'active' ORDER BY user_id",
    );
    for (const { id } of users.rows) {
      summary.users += 1;
      try {
        const result = await syncUser(pool, gmail.config, gmail.fetch, id);
        summary.checked += result.checked;
        summary.newReplies += result.newReplies;
        summary.remaining += result.remaining;
        if (result.error) summary.problems += 1;
      } catch (error) {
        console.error("Scheduled sync failed for one user:", error instanceof Error ? error.name : "error");
        summary.problems += 1;
      }
    }
  }
  return { status: summary.problems || summary.remaining ? "partial" : "succeeded", summary };
}

async function checkFollowUps(pool: pg.Pool): Promise<Outcome> {
  const summary = { users: 0, due: 0 };
  const users = await pool.query<{ id: number }>("SELECT DISTINCT user_id AS id FROM gmail_sends");
  for (const { id } of users.rows) {
    await recoverStale(pool, id);
    await adoptSends(pool, id);
    summary.users += 1;
    summary.due += (await listConversations(pool, id)).filter((c) => c.status === "follow_up_due").length;
  }
  await pool.query("DELETE FROM workflow_runs WHERE started_at < now() - interval '30 days'");
  return { status: "succeeded", summary };
}

export function automationRoutes(pool: pg.Pool, gmail: Gmail, token: string | undefined): Router {
  if (token && token.length < 32) throw new Error("AUTOMATION_TOKEN must be at least 32 characters");
  const router = Router();
  router.use(rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }));
  router.use((req, res, next) => {
    if (!token) return void res.status(404).json({ error: "Not found" });
    const given = /^Bearer (.+)$/.exec(req.get("Authorization") ?? "")?.[1] ?? "";
    if (!timingSafeEqual(digest(given), digest(token))) return void res.status(401).json({ error: "Unauthorized" });
    next();
  });

  router.post("/run", async (req, res) => {
    const input = runSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Invalid request" });
    const { job, runKey } = input.data;
    // A repeated request reports the first run instead of doing the work again.
    const seen = await pool.query("SELECT status, summary FROM workflow_runs WHERE job = $1 AND run_key = $2", [job, runKey]);
    if (seen.rows[0]) return void res.json({ ...seen.rows[0], repeated: true });
    // A run cut off by a restart must not block later ones.
    await pool.query(
      `UPDATE workflow_runs SET status = 'failed', finished_at = now()
       WHERE job = $1 AND status = 'running' AND started_at < now() - interval '15 minutes'`,
      [job],
    );
    const claimed = await pool.query<{ id: number }>(
      "INSERT INTO workflow_runs (job, run_key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id",
      [job, runKey],
    );
    const runId = claimed.rows[0]?.id;
    if (!runId) return void res.status(409).json({ error: "This job is already running" });

    const work: Record<Job, () => Promise<Outcome>> = {
      sync: () => syncAll(pool, gmail),
      follow_ups: () => checkFollowUps(pool),
    };
    let outcome: Outcome = { status: "failed", summary: {} };
    try {
      outcome = await work[job]();
    } finally {
      await pool.query("UPDATE workflow_runs SET status = $2, summary = $3, finished_at = now() WHERE id = $1", [
        runId,
        outcome.status,
        outcome.summary,
      ]);
    }
    res.json(outcome);
  });

  return router;
}
