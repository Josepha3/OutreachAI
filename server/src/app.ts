import cookieParser from "cookie-parser";
import { resolve } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type pg from "pg";
import { analyticsRoutes } from "./analytics/routes.js";
import { createOllamaEmbedder, type Embedder } from "./ai/embed.js";
import { createOllamaChat, ollamaConfig, type Chat } from "./ai/ollama.js";
import { authRoutes } from "./auth/routes.js";
import { requireAuth } from "./auth/session.js";
import { contactRoutes } from "./contacts/routes.js";
import { connectDemoGmail, demoRoutes } from "./demo/routes.js";
import type { DemoGmail } from "./demo/gmail.js";
import { requireCsrfHeader } from "./csrf.js";
import { draftRoutes } from "./drafts/routes.js";
import { CALLBACK_PATH, gmailConfig } from "./gmail/config.js";
import { type Gmail, gmailCallback, gmailRoutes } from "./gmail/routes.js";
import { importRoutes } from "./import/routes.js";
import { automationRoutes } from "./tracking/automation.js";
import { trackingRoutes } from "./tracking/routes.js";
import { rankingRoutes } from "./ranking/routes.js";
import { resumeRoutes } from "./resume/routes.js";

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // Errors from the body parser carry a 4xx status; everything else is our fault.
  const status = typeof err?.status === "number" && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  const message = status === 413 ? "That is too large" : status === 500 ? "Something went wrong" : "Invalid request";
  res.status(status).json({ error: message });
};

type Options = {
  staticDir?: string | null; // the built web app, when there is no separate web server
  demo?: { gmail: DemoGmail; sampleAi: boolean } | null;
};

/** Builds the app without listening, so tests can drive it directly. */
export function createApp(
  pool: pg.Pool,
  chat: Chat = createOllamaChat(ollamaConfig()),
  embedder: Embedder = createOllamaEmbedder(),
  gmail: Gmail = { config: gmailConfig(), fetch },
  // Automated tests pass their own token.
  automationToken = process.env.NODE_ENV === "test" ? undefined : process.env.AUTOMATION_TOKEN,
  { staticDir = null, demo = null }: Options = {},
) {
  const app = express();
  // Serving the page itself means running locally over plain HTTP: do not make browsers
  // rewrite its requests to HTTPS. A public deployment redirects to HTTPS in front of the app.
  app.use(helmet({ contentSecurityPolicy: { directives: staticDir ? { "upgrade-insecure-requests": null } : {} } }));
  app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false }));
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store"); // private data must not be cached
    next();
  });
  app.use("/api", requireCsrfHeader);
  app.use(express.json({ limit: "200kb" })); // a full resume profile is the largest body
  app.use(cookieParser());

  app.get("/api/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  });
  // Tells the page whether to show the demo banner. Nothing private.
  app.get("/api/config", (_req, res) => {
    res.json({ demo: demo !== null, sampleAi: demo?.sampleAi ?? false });
  });
  app.use("/api/auth", authRoutes(pool));
  if (demo) {
    app.use("/api/demo", requireAuth(pool), demoRoutes(pool, demo.gmail));
    // There is no Google in demo mode: connecting just creates the pretend account.
    app.post("/api/gmail/connect", requireAuth(pool), async (req, res) => {
      await connectDemoGmail(pool, res.locals.userId, req.body?.tracking === true);
      res.json({ url: "/?gmail=connected" });
    });
  }
  app.get(CALLBACK_PATH, gmailCallback(pool, gmail)); // no session cookie on Google's redirect
  app.use("/api/gmail", requireAuth(pool), gmailRoutes(pool, gmail));
  app.use("/api/contacts/import", requireAuth(pool), importRoutes(pool));
  app.use("/api/contacts", requireAuth(pool), contactRoutes(pool));
  app.use("/api/resume", requireAuth(pool), resumeRoutes(pool, chat));
  app.use("/api/ranking", requireAuth(pool), rankingRoutes(pool, embedder));
  const busy = { generating: false };
  app.use("/api/drafts", requireAuth(pool), draftRoutes(pool, chat, busy));
  app.use("/api/tracking", requireAuth(pool), trackingRoutes(pool, chat, gmail, busy));
  app.use("/api/analytics", requireAuth(pool), analyticsRoutes(pool));
  // Not under /api, so the web server never forwards browsers to it.
  app.use("/internal/automation", automationRoutes(pool, gmail, automationToken));
  if (staticDir) {
    const root = resolve(staticDir);
    app.use(express.static(root, { index: "index.html" }));
  }
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}
