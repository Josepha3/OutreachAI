import type pg from "pg";
import type { Chat } from "../ai/ollama.js";
import { transaction } from "../db/transaction.js";
import { assembleBody, type Purpose, stripGreetingAndSignOff, writeEmail } from "../drafts/generate.js";
import { getSenderName } from "../drafts/repository.js";
import { GoogleError } from "../gmail/google.js";
import type { Gmail } from "../gmail/routes.js";
import { getGoal } from "../ranking/repository.js";
import { getResume } from "../resume/repository.js";
import { ReadError } from "./gmail-read.js";
import { type Conversation, findConversation, MAX_FOLLOW_UPS } from "./repository.js";
import { checkNow } from "./sync.js";

export class FollowUpError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

/** Why a follow-up is not allowed, or null. Checked before, after and at send time. */
export function blockedReason(c: Conversation): string | null {
  if (c.status === "uncertain") return "Settle the uncertain delivery first";
  if (c.status === "replied") return "They replied, so no follow-up is needed";
  if (c.status === "bounced") return "The email bounced. Check the address";
  if (c.status === "closed") return "This conversation is closed";
  if (c.followUpsSent >= MAX_FOLLOW_UPS) return `You already sent ${MAX_FOLLOW_UPS} follow-ups`;
  if (!c.threadId || c.unavailable) return "Gmail's conversation is not available";
  if (c.contactId === null) return "The contact was deleted";
  return null;
}

const followUpSubject = (subject: string) => `Re: ${subject.replace(/^(re:\s*)+/i, "")}`.slice(0, 150);

async function liveCheck(pool: pg.Pool, gmail: Gmail, userId: number, conversationId: number) {
  if (!gmail.config) return;
  try {
    await checkNow(pool, gmail.config, gmail.fetch, userId, conversationId);
  } catch (error) {
    if (!(error instanceof ReadError || error instanceof GoogleError)) throw error;
    throw new FollowUpError(`Could not check for replies. ${error.message}`, 502);
  }
}

export async function createFollowUp(
  pool: pg.Pool,
  chat: Chat,
  gmail: Gmail,
  userId: number,
  conversationId: number,
  signal?: AbortSignal,
): Promise<{ draftId: number; skipped?: boolean }> {
  const current = async () => {
    const found = (await findConversation(pool, userId, conversationId))!;
    const reason = blockedReason(found);
    if (reason) throw new FollowUpError(reason);
    return found;
  };

  await liveCheck(pool, gmail, userId, conversationId);
  const conversation = await current();
  if (conversation.followUpDraftId !== null) return { draftId: conversation.followUpDraftId, skipped: true };

  const [resume, goal, senderName, previous] = await Promise.all([
    getResume(pool, userId),
    getGoal(pool, userId),
    getSenderName(pool, userId),
    pool.query<{ body: string; purpose: Purpose | null; role: string | null }>(
      `SELECT s.body, d.purpose, c.role FROM gmail_sends s
       LEFT JOIN email_drafts d ON d.id = s.draft_id LEFT JOIN contacts c ON c.id = d.contact_id
       WHERE s.user_id = $1 AND s.conversation_id = $2 AND s.status = 'sent' ORDER BY s.id LIMIT 1`,
      [userId, conversationId],
    ),
  ]);
  const original = previous.rows[0];
  if (!resume || !goal || !senderName || !original) {
    throw new FollowUpError("Your name, resume and outreach goal are needed first", 400);
  }
  const purpose = original.purpose ?? "networking";
  const email = await writeEmail(
    chat,
    {
      purpose,
      goal,
      profile: resume.profile,
      recipient: { role: original.role ?? "", company: conversation.company },
      previous: stripGreetingAndSignOff(original.body),
    },
    signal,
  );
  if (signal?.aborted) throw new FollowUpError("Cancelled");

  // A reply may have arrived while the model was writing.
  await liveCheck(pool, gmail, userId, conversationId);
  await current();
  const draftId = await transaction(pool, async (client) => {
    await client.query("SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE", [conversationId]);
    const result = await client.query<{ id: number }>(
      `INSERT INTO email_drafts (user_id, contact_id, recipient_name, recipient_email, purpose, subject, body, follow_up_of)
       SELECT user_id, contact_id, recipient_name, recipient_email, $3, $4, $5, id FROM conversations c
       WHERE id = $1 AND user_id = $2 AND closed_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.conversation_id = c.id AND r.kind IN ('reply', 'bounce'))
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        conversationId,
        userId,
        purpose,
        followUpSubject(conversation.subject),
        assembleBody(email.body, conversation.recipientName, senderName),
      ],
    );
    return result.rows[0]?.id;
  });
  if (!draftId) throw new FollowUpError("This contact already has an open draft. Finish or delete it first");
  return { draftId };
}
