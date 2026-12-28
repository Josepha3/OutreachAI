import type { Message } from "../src/tracking/gmail-read.js";

/** An in-memory stand-in for Google, used by tests and the benchmark. Nothing leaves the process. */
export class FakeGmail {
  account = { sub: "g-alice", email: "alice@gmail-test.dev" };
  threads = new Map<string, Message[]>();
  history: { id: number; threadId: string }[] = [];
  sends: { threadId: string; mime: string }[] = [];
  reads: string[] = [];
  lastThread = "";
  pageSize = 500;
  historyExpired = false;
  revoked = false;
  sendStatus = 200;
  readStatus = 200;
  failThreadAfter: { count: number; status: number } | null = null;
  onThreadRead: (() => Promise<unknown>) | null = null;
  private counter = 1000;
  private threadReads = 0;

  constructor(public scopes: string[]) {}

  add(threadId: string, from: string, headers: Record<string, string> = {}, labelIds = ["INBOX"]): Message {
    this.counter += 1;
    const message: Message = {
      id: `m${this.counter}`,
      threadId,
      labelIds,
      internalDate: String(Date.now()),
      payload: { headers: Object.entries({ From: from, ...headers }).map(([name, value]) => ({ name, value })) },
    };
    this.threads.set(threadId, [...(this.threads.get(threadId) ?? []), message]);
    this.history.push({ id: this.counter, threadId });
    return message;
  }

  receive(threadId: string, from: string, headers: Record<string, string> = {}, labelIds = ["INBOX"]) {
    this.add(threadId, from, headers, labelIds);
  }

  fetch = (async (input: string, init: RequestInit = {}) => {
    const reply = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status });
    const url = new URL(input);
    if (url.hostname === "oauth2.googleapis.com") {
      if (url.pathname === "/revoke") return reply(200);
      if (this.revoked) return reply(400, { error: "invalid_grant" });
      const claims = {
        ...this.account,
        email_verified: true,
        aud: "test-client",
        iss: "https://accounts.google.com",
        exp: Date.now() / 1000 + 600,
      };
      return reply(200, {
        access_token: "access",
        refresh_token: `refresh-${this.account.sub}`,
        expires_in: 3600,
        scope: this.scopes.join(" "),
        id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`,
      });
    }
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/messages/send") {
      const body = JSON.parse(init.body as string) as { raw: string; threadId?: string };
      const threadId = body.threadId ?? `t${this.sends.length + 1}`;
      this.sends.push({ threadId, mime: Buffer.from(body.raw, "base64url").toString() });
      if (this.sendStatus !== 200) return reply(this.sendStatus);
      const message = this.add(threadId, this.account.email, { "Message-ID": `<rfc-${this.counter}@mail.test>` }, ["SENT"]);
      this.lastThread = threadId;
      return reply(200, { id: message.id, threadId });
    }
    this.reads.push(path);
    if (this.readStatus !== 200) return reply(this.readStatus);
    if (path === "/profile") return reply(200, { historyId: String(this.counter) });
    if (path === "/history") {
      if (this.historyExpired) {
        this.historyExpired = false; // a cursor obtained after this works again
        return reply(404);
      }
      const after = this.history.filter((h) => h.id > Number(url.searchParams.get("startHistoryId")));
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const page = after.slice(start, start + this.pageSize);
      return reply(200, {
        history: page.map((h) => ({ messagesAdded: [{ message: { threadId: h.threadId } }] })),
        historyId: String(this.counter),
        ...(start + this.pageSize < after.length ? { nextPageToken: String(start + this.pageSize) } : {}),
      });
    }
    const [, kind, id] = path.split("/");
    if (kind === "threads") {
      await this.onThreadRead?.();
      this.threadReads += 1;
      if (this.failThreadAfter) {
        if (this.failThreadAfter.count <= 0) return reply(this.failThreadAfter.status);
        this.failThreadAfter.count -= 1;
      }
      const messages = this.threads.get(id!);
      return messages ? reply(200, { id, messages }) : reply(404);
    }
    const found = [...this.threads.values()].flat().find((m) => m.id === id);
    return found ? reply(200, found) : reply(404);
  }) as typeof fetch;
}
