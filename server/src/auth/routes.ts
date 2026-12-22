import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { hashPassword, verifyPassword } from "./password.js";
import { createUser, findUserByEmail } from "./repository.js";
import { loginSchema, registerSchema } from "./schema.js";
import { endSession, requireAuth, startSession } from "./session.js";

const limiter = (windowMinutes: number, limit: number, skipSuccessfulRequests = false) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    skipSuccessfulRequests,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Try again later." },
  });

export function authRoutes(pool: pg.Pool): Router {
  const router = Router();
  // Verified against when the email is unknown, so both failures take as long.
  const decoyHash = hashPassword("decoy password, never accepted");

  router.post("/register", limiter(60, 10), async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid details" });
      return;
    }
    const user = await createUser(pool, parsed.data.email, await hashPassword(parsed.data.password));
    if (!user) {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    await startSession(pool, req, res, user.id);
    res.status(201).json(user);
  });

  // Only failed logins count towards the limit.
  router.post("/login", limiter(15, 10, true), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    const found = parsed.success ? await findUserByEmail(pool, parsed.data.email) : null;
    const correct =
      parsed.success && (await verifyPassword(parsed.data.password, found?.passwordHash ?? (await decoyHash)));
    if (!found || !correct) {
      res.status(401).json({ error: "Wrong email or password" });
      return;
    }
    await startSession(pool, req, res, found.id);
    res.json({ id: found.id, email: found.email });
  });

  router.post("/logout", async (req, res) => {
    await endSession(pool, req, res);
    res.status(204).end();
  });

  router.get("/me", requireAuth(pool), (_req, res) => {
    res.json(res.locals.user);
  });

  return router;
}
