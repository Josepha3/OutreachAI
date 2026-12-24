import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import type { Embedder } from "../ai/embed.js";
import { getGoal, getSelection, saveGoal, saveSelection } from "./repository.js";
import { rankForUser } from "./service.js";

const goalSchema = z.object({
  goal: z
    .string()
    .transform((v) => v.toWellFormed().replace(/\0/g, "").trim())
    .pipe(z.string().min(10, "Describe your goal in at least 10 characters").max(500, "Keep your goal under 500 characters")),
});

export const MAX_SELECTED = 50;
const selectionSchema = z.object({
  contactIds: z.array(z.number().int().positive().max(2_147_483_647)).max(MAX_SELECTED),
});

export function rankingRoutes(pool: pg.Pool, embedder: Embedder): Router {
  const router = Router();
  const running = new Set<number>(); // one ranking per user at a time
  const MAX_RUNNING = 3; // and only a few at once on this machine

  const limiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 30,
    keyGenerator: (_req, res) => `user:${res.locals.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many rankings. Try again in a few minutes." },
  });

  router.get("/", async (_req, res) => {
    const userId: number = res.locals.userId;
    res.json({ goal: await getGoal(pool, userId), selected: await getSelection(pool, userId) });
  });

  router.post("/", limiter, async (req, res) => {
    const userId: number = res.locals.userId;
    const parsed = goalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid goal" });
      return;
    }
    if (running.has(userId)) {
      res.status(429).json({ error: "A ranking is already running" });
      return;
    }
    if (running.size >= MAX_RUNNING) {
      res.status(429).json({ error: "The server is busy ranking. Try again shortly." });
      return;
    }
    running.add(userId);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      await saveGoal(pool, userId, parsed.data.goal);
      res.json(await rankForUser(pool, userId, parsed.data.goal, embedder, abort.signal));
    } finally {
      running.delete(userId);
    }
  });

  router.put("/selection", async (req, res) => {
    const parsed = selectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: `Select at most ${MAX_SELECTED} contacts` });
      return;
    }
    res.json({ selected: await saveSelection(pool, res.locals.userId, parsed.data.contactIds) });
  });

  return router;
}
