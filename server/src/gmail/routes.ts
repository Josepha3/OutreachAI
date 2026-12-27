import { type CookieOptions, type RequestHandler, Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { sessionToken } from "../auth/session.js";
import { CALLBACK_PATH, type GmailConfig } from "./config.js";
import * as connection from "./connection.js";
import * as google from "./google.js";
import * as sending from "./sending.js";

export type Gmail = { config: GmailConfig | null; fetch: google.Fetch };

const COOKIE = "outreach_gmail_state";
// Lax, unlike the session cookie: it must come back on the redirect from Google.
const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: CALLBACK_PATH,
});

const id = z.coerce.number().int().positive().max(2_147_483_647);
const sendSchema = z.object({
  version: id,
  sender: z.string().max(320),
  recipient: z.string().max(320),
  repeat: z.boolean().default(false),
});
const resolveSchema = z.object({ wasSent: z.boolean() });

/**
 * Where Google sends the browser back. The session cookie is not sent on this cross-site
 * redirect, so the single-use state plus its cookie identify the user. Only fixed words
 * are ever put in the redirect.
 */
export function gmailCallback(pool: pg.Pool, { config, fetch }: Gmail): RequestHandler {
  return async (req, res) => {
    const finish = (result: string) => res.redirect(303, `/?gmail=${result}`);
    res.set("Referrer-Policy", "no-referrer"); // the address holds a one-time code
    if (!config) return finish("failed");
    const { state, code, error } = req.query;
    const cookie: unknown = req.cookies?.[COOKIE];
    res.clearCookie(COOKIE, cookieOptions());
    if (typeof state !== "string" || typeof cookie !== "string") return finish("expired");
    const pending = await connection.consumeState(pool, state, cookie);
    if (!pending) return finish("expired");
    if (error || typeof code !== "string") return finish("cancelled");
    try {
      finish(await connection.finishConnect(pool, config, fetch, pending, code));
    } catch (err) {
      if (!(err instanceof google.GoogleError)) throw err;
      finish("failed");
    }
  };
}

const limiter = (limit: number) =>
  rateLimit({
    windowMs: 10 * 60_000,
    limit,
    keyGenerator: (_req, res) => `user:${res.locals.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Wait a few minutes." },
  });

export function gmailRoutes(pool: pg.Pool, { config, fetch }: Gmail): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const userId: number = res.locals.userId;
    await sending.recoverStale(pool, userId);
    res.json({
      configured: config !== null,
      account: config ? await connection.connectionStatus(pool, userId) : null,
      sends: await sending.listSends(pool, userId), // history stays visible even when switched off
      usedToday: await sending.usedToday(pool, userId),
      dailyLimit: config?.dailyLimit ?? 0,
    });
  });

  // Resolving needs only the database, so it works even if Gmail was switched off.
  router.post("/sends/:id/resolve", async (req, res) => {
    const sendId = id.safeParse(req.params.id);
    const input = resolveSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Invalid request" });
    const userId: number = res.locals.userId;
    const result = sendId.success ? await sending.resolveUncertain(pool, userId, sendId.data, input.data.wasSent) : null;
    if (!result) return void res.status(404).json({ error: "No unsettled email found" });
    res.json({ send: result });
  });

  router.use((_req, res, next) => {
    if (config) return next();
    res.status(503).json({ error: "Gmail is not set up on this server" });
  });

  router.post("/connect", limiter(10), async (req, res) => {
    // Reading headers is only requested when the user asks for reply tracking.
    const tracking = req.body?.tracking === true;
    const { url, cookie } = await connection.beginConnect(pool, config!, res.locals.userId, sessionToken(req)!, tracking);
    res.cookie(COOKIE, cookie, { ...cookieOptions(), maxAge: connection.STATE_MINUTES * 60_000 });
    res.json({ url });
  });

  router.delete("/", async (_req, res) => {
    res.json(await connection.disconnect(pool, config!, fetch, res.locals.userId));
  });

  router.post("/send/:draftId", limiter(10), async (req, res) => {
    const draftId = id.safeParse(req.params.draftId);
    if (!draftId.success) return void res.status(404).json({ error: "Draft not found" });
    const input = sendSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Confirm the sender and recipient first" });
    const userId: number = res.locals.userId;
    await sending.recoverStale(pool, userId);
    try {
      res.json({ send: await sending.sendDraft(pool, config!, fetch, userId, draftId.data, input.data) });
    } catch (error) {
      if (!(error instanceof sending.Refused)) throw error;
      res.status(error.status).json({ error: error.message, ...(error.repeat ? { repeat: true } : {}) });
    }
  });

  return router;
}
