import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { adoptSends } from "../tracking/sync.js";
import { getAnalytics } from "./query.js";

const day = z.iso.date().refine((d) => d >= "2000-01-01" && d <= "2100-12-31");

/** Only IANA names. Offsets such as "+05:00" mean the opposite to PostgreSQL. */
function isTimeZone(value: string) {
  if (!/^[A-Za-z]+(\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const query = z
  .strictObject({ from: day.optional(), to: day.optional(), tz: z.string().max(64).refine(isTimeZone).default("UTC") })
  .refine((q) => !q.from || !q.to || q.from <= q.to, "from is after to");

export function analyticsRoutes(pool: pg.Pool): Router {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      keyGenerator: (_req, res) => `user:${res.locals.userId}`,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Too many requests. Wait a minute." },
    }),
  );

  router.get("/", async (req, res) => {
    const input = query.safeParse(req.query);
    if (!input.success) return void res.status(400).json({ error: "Choose a valid date range" });
    const userId: number = res.locals.userId;
    await adoptSends(pool, userId); // emails sent before reply tracking existed still count
    const { from = null, to = null, tz } = input.data;
    try {
      res.json(await getAnalytics(pool, userId, { from, to, timeZone: tz }));
    } catch (error) {
      // A time zone this computer knows but the database does not.
      if ((error as { code?: string }).code !== "22023") throw error;
      res.status(400).json({ error: "Unknown time zone" });
    }
  });

  return router;
}
