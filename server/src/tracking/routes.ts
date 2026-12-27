import { type Response, Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { AiError, type Chat } from "../ai/ollama.js";
import type { Gmail } from "../gmail/routes.js";
import { createFollowUp, FollowUpError } from "./followup.js";
import * as repo from "./repository.js";
import { adoptSends, syncUser } from "./sync.js";

const id = z.coerce.number().int().positive().max(2_147_483_647);
const actionSchema = z.object({
  action: z.enum(["close", "reopen", "dismiss", "restore", "postpone"]),
  days: z.number().int().min(1).max(60).default(repo.DEFAULT_INTERVAL_DAYS),
});
const settingsSchema = z.object({ intervalDays: z.number().int().min(1).max(60) });

const limiter = (windowMinutes: number, limit: number) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    keyGenerator: (_req, res) => `user:${res.locals.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Wait a few minutes." },
  });

export function trackingRoutes(pool: pg.Pool, chat: Chat, gmail: Gmail, busy: { generating: boolean }): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const userId: number = res.locals.userId;
    await adoptSends(pool, userId);
    const account = await pool.query(
      `SELECT email, status = 'active' AS active, can_track AS "canTrack" FROM gmail_connections WHERE user_id = $1`,
      [userId],
    );
    const sync = await pool.query(
      `SELECT last_sync_at AS "lastSyncAt", last_status AS status, last_error AS error FROM gmail_sync_state WHERE user_id = $1`,
      [userId],
    );
    const simulated = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM sent_messages WHERE user_id = $1", [userId]);
    res.json({
      configured: gmail.config !== null,
      account: account.rows[0] ?? null,
      sync: sync.rows[0] ?? { lastSyncAt: null, status: null, error: null },
      intervalDays: await repo.getInterval(pool, userId),
      simulatedCount: simulated.rows[0]!.n,
      conversations: await repo.listConversations(pool, userId),
    });
  });

  router.post("/sync", limiter(1, 6), async (_req, res) => {
    if (!gmail.config) return void res.status(503).json({ error: "Gmail is not set up on this server" });
    const result = await syncUser(pool, gmail.config, gmail.fetch, res.locals.userId);
    if (result.status === "off") return void res.status(403).json({ error: "Enable reply tracking first" });
    if (result.status === "busy") return void res.status(409).json({ error: "A sync is already running" });
    res.json(result);
  });

  router.put("/settings", async (req, res) => {
    const input = settingsSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Choose 1 to 60 days" });
    await repo.setInterval(pool, res.locals.userId, input.data.intervalDays);
    res.json(input.data);
  });

  /** The conversation, only if it is this user's. */
  async function find(res: Response, rawId: unknown) {
    const parsed = id.safeParse(rawId);
    const found = parsed.success ? await repo.findConversation(pool, res.locals.userId, parsed.data) : null;
    if (!found) res.status(404).json({ error: "Conversation not found" });
    return found;
  }

  router.get("/:id", async (req, res) => {
    const found = await find(res, req.params.id);
    if (found) res.json({ conversation: found, ...(await repo.conversationDetail(pool, res.locals.userId, found.id)) });
  });

  router.post("/:id/action", async (req, res) => {
    const found = await find(res, req.params.id);
    if (!found) return;
    const input = actionSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Invalid request" });
    await repo.applyAction(pool, res.locals.userId, found.id, input.data.action, input.data.days);
    res.json({ conversation: await repo.findConversation(pool, res.locals.userId, found.id) });
  });

  router.post("/:id/follow-up", limiter(10, 30), async (req, res) => {
    const found = await find(res, req.params.id);
    if (!found) return;
    if (busy.generating) return void res.status(429).json({ error: "Another draft is being generated" });
    busy.generating = true;
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      res.json(await createFollowUp(pool, chat, gmail, res.locals.userId, found.id, abort.signal));
    } catch (error) {
      if (abort.signal.aborted) return;
      if (error instanceof FollowUpError || error instanceof AiError) {
        return void res.status(error.status).json({ error: error.message });
      }
      throw error;
    } finally {
      busy.generating = false;
    }
  });

  return router;
}
