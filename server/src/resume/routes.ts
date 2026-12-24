import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { AiError, type Chat } from "../ai/ollama.js";
import { analyzeResume } from "./extract.js";
import { extractText, MAX_PDF_BYTES, PdfError } from "./pdf.js";
import { deleteResume, getResume, saveResume } from "./repository.js";
import { saveResumeSchema } from "./schema.js";

export function resumeRoutes(pool: pg.Pool, chat: Chat): Router {
  const router = Router();
  // A local model handles one large request at a time on a laptop.
  let busy = false;

  const limiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 10,
    keyGenerator: (_req, res) => `user:${res.locals.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many uploads. Try again in a few minutes." },
  });

  router.get("/", async (_req, res) => {
    res.json({ resume: await getResume(pool, res.locals.userId) });
  });

  // Returns a draft for review. Nothing is written to disk or the database.
  router.post(
    "/analyze",
    limiter,
    express.raw({ type: "application/pdf", limit: MAX_PDF_BYTES }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({ error: "Upload a PDF file" });
        return;
      }
      if (busy) {
        res.status(429).json({ error: "Another resume is being analysed. Try again shortly." });
        return;
      }
      busy = true;
      const abort = new AbortController();
      res.on("close", () => abort.abort()); // stop the model if the user leaves
      try {
        const resume = await extractText(req.body);
        res.json(await analyzeResume(chat, resume, abort.signal));
      } catch (error) {
        if (error instanceof PdfError) res.status(400).json({ error: error.message });
        else if (error instanceof AiError) res.status(error.status).json({ error: error.message });
        else throw error;
      } finally {
        busy = false;
      }
    },
  );

  router.put("/", async (req, res) => {
    const parsed = saveResumeSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json({ error: issue ? `${issue.path.join(".")}: ${issue.message}` : "Invalid details" });
      return;
    }
    res.json({ resume: await saveResume(pool, res.locals.userId, parsed.data.filename, parsed.data.profile) });
  });

  router.delete("/", async (_req, res) => {
    await deleteResume(pool, res.locals.userId);
    res.status(204).end();
  });

  return router;
}
