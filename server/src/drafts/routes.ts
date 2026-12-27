import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { AiError, type Chat } from "../ai/ollama.js";
import { getGoal } from "../ranking/repository.js";
import { getResume } from "../resume/repository.js";
import { assembleBody, purposes, writeEmail, type Purpose } from "./generate.js";
import * as repo from "./repository.js";

const id = z.coerce.number().int().positive().max(2_147_483_647);
const text = (min: number, max: number, label: string) =>
  z
    .string()
    .transform((v) => v.toWellFormed().replace(/\0/g, "").replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().min(min, `${label} is required`).max(max, `${label} is too long`));

const nameSchema = z.object({ name: text(1, 100, "Your name").refine((v) => !v.includes("\n"), "Use one line") });
const generateSchema = z.object({ contactId: id, purpose: z.enum(purposes) });
const versionSchema = z.object({ version: id });
const editSchema = z.object({
  version: id,
  subject: text(1, 150, "Subject").refine((v) => !v.includes("\n"), "Subject must be one line"),
  body: text(1, 3000, "Message"),
});

function parse<T>(schema: z.ZodType<T>, value: unknown, res: Response): T | null {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  res.status(400).json({ error: result.error.issues[0]?.message ?? "Invalid request" });
  return null;
}

export function draftRoutes(pool: pg.Pool, chat: Chat, busy = { generating: false }): Router {
  const router = Router();

  const limiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 120,
    keyGenerator: (_req, res) => `user:${res.locals.userId}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many drafts generated. Try again in a few minutes." },
  });

  router.get("/", async (_req, res) => {
    const userId: number = res.locals.userId;
    const [drafts, sent, senderName, selected, goal, resume] = await Promise.all([
      repo.listDrafts(pool, userId),
      repo.listSent(pool, userId),
      repo.getSenderName(pool, userId),
      repo.selectedContacts(pool, userId),
      getGoal(pool, userId),
      getResume(pool, userId),
    ]);
    res.json({ drafts, sent, senderName, selected, goal, hasResume: resume !== null });
  });

  router.put("/sender", async (req, res) => {
    const input = parse(nameSchema, req.body, res);
    if (!input) return;
    await repo.saveSenderName(pool, res.locals.userId, input.name);
    res.json({ senderName: input.name });
  });

  /** Gathers the facts, runs the model, and hands the finished text to `store`. */
  async function generate(
    res: Response,
    userId: number,
    contactId: number,
    purpose: Purpose,
    store: (subject: string, body: string) => Promise<repo.Draft | null>,
  ) {
    const [contact, resume, goal, senderName] = await Promise.all([
      repo.findContact(pool, userId, contactId),
      getResume(pool, userId),
      getGoal(pool, userId),
      repo.getSenderName(pool, userId),
    ]);
    if (!contact) return void res.status(404).json({ error: "Contact not found" });
    const missing = !senderName
      ? "Save your name on the Drafts tab first"
      : !resume
        ? "Save your resume first"
        : !goal
          ? "Enter an outreach goal on the Ranking tab first"
          : null;
    if (missing) return void res.status(400).json({ error: missing });
    if (busy.generating) return void res.status(429).json({ error: "Another draft is being generated" });

    busy.generating = true; // a laptop model writes one email at a time
    const abort = new AbortController();
    res.on("close", () => abort.abort()); // Cancel in the browser stops the model
    try {
      const email = await writeEmail(chat, { purpose, goal, profile: resume!.profile, recipient: contact }, abort.signal);
      if (abort.signal.aborted) return;
      const draft = await store(email.subject, assembleBody(email.body, contact.name, senderName));
      if (!draft) return void res.status(409).json({ error: "The draft or contact changed while generating" });
      res.json({ draft });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        return void res.status(409).json({ error: "This contact already has an open draft" });
      }
      if (!(error instanceof AiError)) throw error;
      res.status(error.status).json({ error: error.message });
    } finally {
      busy.generating = false;
    }
  }

  router.post("/generate", limiter, async (req, res) => {
    const input = parse(generateSchema, req.body, res);
    if (!input) return;
    const userId: number = res.locals.userId;
    // Running a batch again only fills the gaps.
    const open = await repo.findOpenDraft(pool, userId, input.contactId);
    if (open) return void res.json({ draft: open, skipped: true });
    await generate(res, userId, input.contactId, input.purpose, (subject, body) =>
      repo.insertDraft(pool, userId, input.contactId, input.purpose, subject, body),
    );
  });

  router.post("/:id/regenerate", limiter, async (req, res) => {
    const userId: number = res.locals.userId;
    const draftId = id.safeParse(req.params.id);
    const draft = draftId.success ? await repo.findDraft(pool, userId, draftId.data) : null;
    if (!draft) return void res.status(404).json({ error: "Draft not found" });
    const input = parse(versionSchema, req.body, res);
    if (!input) return;
    // Check before spending model time.
    if (draft.status === "sent" || draft.status === "sending" || draft.version !== input.version || draft.contactId === null) {
      return void res.status(409).json({ error: "This draft can no longer be regenerated. Refresh to see it." });
    }
    if (draft.followUpOf !== null) {
      return void res.status(409).json({ error: "Delete this follow-up and draft a new one from the Tracking tab" });
    }
    if (draft.status === "rejected" && (await repo.findOpenDraft(pool, userId, draft.contactId))) {
      return void res.status(409).json({ error: "This contact already has an open draft" });
    }
    await generate(res, userId, draft.contactId, draft.purpose, (subject, body) =>
      repo.replaceText(pool, userId, draft.id, input.version, subject, body),
    );
  });

  /** A state change: 404 if it is not yours, 409 if its state or version has moved on. */
  async function transition(res: Response, rawId: unknown, work: (userId: number, draftId: number) => Promise<unknown>) {
    const userId: number = res.locals.userId;
    const draftId = id.safeParse(rawId);
    if (!draftId.success || !(await repo.findDraft(pool, userId, draftId.data))) {
      return void res.status(404).json({ error: "Draft not found" });
    }
    try {
      const result = await work(userId, draftId.data);
      if (result) return void res.json({ draft: result === true ? null : result });
    } catch (error) {
      // Reopening a rejected draft when the contact already has another open one.
      if ((error as { code?: string }).code !== "23505") throw error;
      return void res.status(409).json({ error: "This contact already has an open draft" });
    }
    res.status(409).json({ error: "That is not allowed for this draft now. Refresh to see its latest state." });
  }

  router.put("/:id", async (req, res) => {
    const input = parse(editSchema, req.body, res);
    if (!input) return;
    await transition(res, req.params.id, (u, d) => repo.replaceText(pool, u, d, input.version, input.subject, input.body));
  });

  for (const [path, action] of [["approve", repo.approve], ["reject", repo.reject], ["send", repo.simulateSend]] as const) {
    router.post(`/:id/${path}`, async (req, res) => {
      const input = parse(versionSchema, req.body, res);
      if (!input) return;
      await transition(res, req.params.id, (u, d) => action(pool, u, d, input.version));
    });
  }

  router.delete("/:id", async (req, res) => {
    const input = parse(versionSchema, req.query, res);
    if (!input) return;
    await transition(res, req.params.id, (u, d) => repo.removeDraft(pool, u, d, input.version));
  });

  return router;
}
