import type { CookieOptions, Request, RequestHandler, Response } from "express";
import type pg from "pg";
import { createSession, deleteSession, findSessionUser, SESSION_MS } from "./repository.js";

// Cookies ignore ports, so the demo needs its own name or it would sign the real app out.
export const cookieName = (env: NodeJS.ProcessEnv = process.env) => (env.DEMO_MODE === "1" ? "outreach_demo_session" : "outreach_session");
const COOKIE = cookieName();

const cookieOptions = (): CookieOptions => ({
  httpOnly: true, // page scripts cannot read it
  sameSite: "strict", // other sites cannot make the browser send it
  secure: process.env.NODE_ENV === "production", // HTTPS only once deployed
  path: "/",
});

export function sessionToken(req: Request): string | undefined {
  const value: unknown = req.cookies?.[COOKIE];
  return typeof value === "string" ? value : undefined;
}

/** Always issues a fresh token and retires whatever the browser sent. */
export async function startSession(pool: pg.Pool, req: Request, res: Response, userId: number) {
  const old = sessionToken(req);
  if (old) await deleteSession(pool, old);
  res.cookie(COOKIE, await createSession(pool, userId), { ...cookieOptions(), maxAge: SESSION_MS });
}

export async function endSession(pool: pg.Pool, req: Request, res: Response) {
  const token = sessionToken(req);
  if (token) await deleteSession(pool, token);
  res.clearCookie(COOKIE, cookieOptions());
}

export function requireAuth(pool: pg.Pool): RequestHandler {
  return async (req, res, next) => {
    const token = sessionToken(req);
    const user = token ? await findSessionUser(pool, token) : null;
    if (!user) {
      res.status(401).json({ error: "Please log in" });
      return;
    }
    // A tab still showing another account must not act on this one.
    const shownUser = req.get("X-OutreachAI-User");
    if (shownUser && shownUser !== String(user.id)) {
      res.status(412).json({ error: "You are signed in as a different user" });
      return;
    }
    res.locals.userId = user.id;
    res.locals.user = user;
    next();
  };
}
