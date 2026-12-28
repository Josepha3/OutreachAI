import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { encrypt } from "../gmail/crypto.js";
import { findConversation } from "../tracking/repository.js";
import { demoGmailConfig, demoMailbox } from "./config.js";
import type { DemoGmail } from "./gmail.js";

/** Creates the pretend Gmail connection, standing in for Google's consent screen. */
export async function connectDemoGmail(pool: pg.Pool, userId: number, tracking: boolean) {
  const token = (kind: string) => encrypt(demoGmailConfig.key, "demo", `gmail:${userId}:${kind}`);
  await pool.query(
    `INSERT INTO gmail_connections (user_id, google_sub, email, refresh_token_enc, access_token_enc, access_expires_at, can_track)
     VALUES ($1, $2, $3, $4, $5, now() + interval '1 day', $6)
     ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, refresh_token_enc = EXCLUDED.refresh_token_enc,
       access_token_enc = EXCLUDED.access_token_enc, access_expires_at = EXCLUDED.access_expires_at,
       status = 'active', can_track = EXCLUDED.can_track`,
    [userId, `demo-${userId}`, demoMailbox, token("refresh"), token("access"), tracking],
  );
}

const reply = z.object({ conversationId: z.number().int().positive().max(2_147_483_647) });

/** Only mounted in demo mode. */
export function demoRoutes(pool: pg.Pool, gmail: DemoGmail): Router {
  const router = Router();
  router.post("/reply", async (req, res) => {
    const input = reply.safeParse(req.body);
    if (!input.success) return void res.status(400).json({ error: "Invalid request" });
    const found = await findConversation(pool, res.locals.userId, input.data.conversationId);
    if (!found?.threadId) return void res.status(404).json({ error: "Conversation not found" });
    gmail.receiveReply(found.threadId, found.recipientEmail);
    res.status(204).end();
  });
  return router;
}
