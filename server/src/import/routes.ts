import express, { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { CsvError, MAX_BYTES, parseContactsCsv, type ParsedRow } from "./parse.js";
import { findExistingEmails, insertContacts } from "./repository.js";

/** Reads and checks the upload, or answers with the reason and returns null. */
function readUpload(req: Request, res: Response) {
  if (!Buffer.isBuffer(req.body)) {
    res.status(415).json({ error: "Upload a .csv file" });
    return null;
  }
  try {
    return parseContactsCsv(req.body);
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    res.status(400).json({ error: error.message });
    return null;
  }
}

const validContacts = (rows: ParsedRow[]) => rows.flatMap((row) => (row.status === "valid" ? [row.contact] : []));

export function importRoutes(pool: pg.Pool): Router {
  const router = Router();

  // Parsing costs CPU, so limit it per account. Requires requireAuth before it.
  router.use(
    rateLimit({
      windowMs: 10 * 60_000,
      limit: 30,
      keyGenerator: (_req, res) => `user:${res.locals.userId}`,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Too many imports. Try again in a few minutes." },
    }),
  );
  const csvBody = express.raw({ type: "text/csv", limit: MAX_BYTES });

  // Writes nothing.
  router.post("/preview", csvBody, async (req, res) => {
    const file = readUpload(req, res);
    if (!file) return;
    const emails = validContacts(file.rows).map((contact) => contact.email);
    const existing = await findExistingEmails(pool, res.locals.userId, emails);

    const rows = file.rows.map(({ row, name, email, company, role, status, errors }) =>
      status === "valid" && existing.has(email)
        ? { row, name, email, company, role, status: "already_exists", errors: ["Already in your contacts"] }
        : { row, name, email, company, role, status: status === "valid" ? "ready" : status, errors },
    );
    res.json({ rows, ignoredColumns: file.ignoredColumns });
  });

  // Takes the file again and re-checks it: a preview sent by the browser is never trusted.
  router.post("/", csvBody, async (req, res) => {
    const file = readUpload(req, res);
    if (!file) return;
    const contacts = validContacts(file.rows);
    const inserted = contacts.length ? await insertContacts(pool, res.locals.userId, contacts) : new Set<string>();
    res.json({ imported: inserted.size, skipped: file.rows.length - inserted.size });
  });

  return router;
}
