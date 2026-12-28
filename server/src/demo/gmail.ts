import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Fetch } from "../gmail/google.js";
import type { Message } from "../tracking/gmail-read.js";

/**
 * A pretend Gmail for demo mode. It never opens a network connection. Threads are rebuilt
 * from the demo database, so they survive a restart; simulated replies wait here until the
 * next sync reads them.
 */
export function createDemoGmail(pool: pg.Pool) {
  const boot = randomUUID().slice(0, 8);
  const waiting = new Map<string, Message[]>(); // replies not yet synced
  const changes: string[] = []; // thread ids, in order

  const message = (id: string, threadId: string, headers: Record<string, string>, at: Date, labelIds = ["INBOX"]): Message => ({
    id,
    threadId,
    labelIds,
    internalDate: String(at.getTime()),
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  });

  async function thread(threadId: string): Promise<Message[]> {
    const sent = await pool.query<{ id: string; from: string; at: Date | null; messageId: string }>(
      `SELECT gmail_message_id AS id, sender_email AS "from", sent_at AS at, message_id AS "messageId"
       FROM gmail_sends WHERE gmail_thread_id = $1 AND status = 'sent' ORDER BY id`,
      [threadId],
    );
    const received = await pool.query<{ id: string; from: string; kind: string; at: Date }>(
      `SELECT r.gmail_message_id AS id, r.from_email AS "from", r.kind, r.received_at AS at
       FROM replies r JOIN conversations c ON c.id = r.conversation_id WHERE c.thread_id = $1 ORDER BY r.id`,
      [threadId],
    );
    const stored = received.rows.map((r) =>
      message(r.id, threadId, { From: r.from, ...(r.kind === "auto" ? { "Auto-Submitted": "auto-replied" } : {}) }, r.at),
    );
    const have = new Set(stored.map((m) => m.id));
    return [
      ...sent.rows.map((s) => message(s.id, threadId, { From: s.from, "Message-ID": s.messageId }, s.at ?? new Date(), ["SENT"])),
      ...stored,
      ...(waiting.get(threadId) ?? []).filter((m) => !have.has(m.id)),
    ];
  }

  const json = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status });

  const fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.hostname === "oauth2.googleapis.com") {
      return json(200, url.pathname === "/revoke" ? {} : { access_token: "demo", expires_in: 3600, scope: "" });
    }
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/messages/send") {
      const body = JSON.parse(init.body as string) as { threadId?: string };
      return json(200, { id: `demo-msg-${randomUUID()}`, threadId: body.threadId ?? `demo-thread-${randomUUID()}` });
    }
    if (path === "/profile") return json(200, { historyId: `${boot}.${changes.length}` });
    if (path === "/history") {
      const [from, index] = (url.searchParams.get("startHistoryId") ?? "").split(".");
      if (from !== boot) return json(404); // the app was restarted: check everything
      return json(200, {
        history: changes.slice(Number(index)).map((threadId) => ({ messagesAdded: [{ message: { threadId } }] })),
        historyId: `${boot}.${changes.length}`,
      });
    }
    const [, kind, id] = path.split("/");
    if (kind === "threads") {
      const messages = await thread(decodeURIComponent(id!));
      return messages.length ? json(200, { id, messages }) : json(404);
    }
    return json(404);
  }) as Fetch;

  /** Pretends the person answered. The next sync finds it. */
  function receiveReply(threadId: string, from: string) {
    const list = waiting.get(threadId) ?? [];
    list.push(message(`demo-reply-${randomUUID()}`, threadId, { From: from }, new Date()));
    waiting.set(threadId, list);
    changes.push(threadId);
  }

  return { fetch, receiveReply };
}

export type DemoGmail = ReturnType<typeof createDemoGmail>;
