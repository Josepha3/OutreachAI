import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type pg from "pg";
import { authRoutes } from "./auth/routes.js";
import { requireAuth } from "./auth/session.js";
import { contactRoutes } from "./contacts/routes.js";
import { requireCsrfHeader } from "./csrf.js";
import { importRoutes } from "./import/routes.js";

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // Errors from the body parser carry a 4xx status; everything else is our fault.
  const status = typeof err?.status === "number" && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  const message = status === 413 ? "That is too large" : status === 500 ? "Something went wrong" : "Invalid request";
  res.status(status).json({ error: message });
};

/** Builds the app without listening, so tests can drive it directly. */
export function createApp(pool: pg.Pool) {
  const app = express();
  app.use(helmet());
  app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false }));
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store"); // private data must not be cached
    next();
  });
  app.use("/api", requireCsrfHeader);
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/api/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  });
  app.use("/api/auth", authRoutes(pool));
  app.use("/api/contacts/import", requireAuth(pool), importRoutes(pool));
  app.use("/api/contacts", requireAuth(pool), contactRoutes(pool));
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}
