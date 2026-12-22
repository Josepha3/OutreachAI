import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { newContactSchema } from "./schema.js";
import { createContact, deleteContact, listContacts } from "./repository.js";

const idSchema = z.coerce.number().int().positive().max(2_147_483_647);

export function contactRoutes(pool: pg.Pool): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    res.json(await listContacts(pool, res.locals.userId));
  });

  router.post("/", async (req, res) => {
    const parsed = newContactSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid contact" });
      return;
    }
    const created = await createContact(pool, res.locals.userId, parsed.data);
    if (!created) {
      res.status(409).json({ error: "A contact with this email already exists" });
      return;
    }
    res.status(201).json(created);
  });

  router.delete("/:id", async (req, res) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success || !(await deleteContact(pool, res.locals.userId, id.data))) {
      res.status(404).json({ error: "Contact not found" });
      return;
    }
    res.status(204).end();
  });

  return router;
}
