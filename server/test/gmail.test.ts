import { randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "../src/ai/ollama.js";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { gmailConfig, SEND_SCOPE, type GmailConfig } from "../src/gmail/config.js";
import { decrypt, encrypt } from "../src/gmail/crypto.js";
import { buildRawMessage, recipientProblem } from "../src/gmail/message.js";
import { createTestPool, csrf, password, signedIn } from "./helpers.js";

// Google is faked throughout: no test can reach the network or send mail.
const config: GmailConfig = {
  clientId: "test-client",
  clientSecret: "test-secret",
  redirectUri: "http://localhost:5173/api/gmail/callback",
  key: randomBytes(32),
  dailyLimit: 3,
};

const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const reply = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status });

type Handler = (body: URLSearchParams | { raw: string }) => Response | Promise<Response>;
let account: { sub: string; email: string; scope: string; aud: string };
let tokenHandler: Handler;
let sendHandler: Handler;
let calls: { url: string; body: any }[];

const grant = () =>
  reply(200, {
    access_token: `access-${randomBytes(4).toString("hex")}`,
    refresh_token: `refresh-${account.sub}`,
    expires_in: 3600,
    scope: account.scope,
    id_token: idToken({
      sub: account.sub,
      email: account.email,
      email_verified: true,
      aud: account.aud,
      iss: "https://accounts.google.com",
      exp: Date.now() / 1000 + 600,
    }),
  });

const fakeFetch = (async (url: string, init: RequestInit) => {
  const body = init.body instanceof URLSearchParams ? init.body : JSON.parse(init.body as string);
  calls.push({ url, body });
  if (url.endsWith("/token")) return tokenHandler(body);
  if (url.endsWith("/revoke")) return reply(200);
  if (url.endsWith("/messages/send")) return sendHandler(body);
  throw new Error(`unexpected request to ${url}`);
}) as typeof fetch;

const sendCalls = () => calls.filter((c) => c.url.endsWith("/messages/send"));
const networkError = (code: string) => () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code } }));

const profile = {
  version: 1,
  technicalSkills: [],
  programmingLanguages: ["Python"],
  frameworks: ["React"],
  interests: [],
  education: [],
  experience: [],
  projects: [{ name: "StudyBuddy", description: "A scheduler.", technologies: ["React"] }],
};
const email = JSON.stringify({
  subject: "Internship question",
  body: "I built StudyBuddy with React and I am looking for a software internship. I would value any advice you have on applying to your team.",
});

const pool = createTestPool();
const chat = vi.fn<(r: ChatRequest) => Promise<string>>();
const embedder = { model: "t", embed: async (texts: string[]) => texts.map(() => [1, 0]) };
let app: ReturnType<typeof createApp>;
type Agent = Awaited<ReturnType<typeof signedIn>>;
type Draft = { id: number; version: number; recipientEmail: string };
let alice: Agent;
let contacts = 0;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  account = { sub: "g-alice", email: "alice@gmail-test.dev", scope: `openid ${SEND_SCOPE}`, aud: "test-client" };
  tokenHandler = grant;
  sendHandler = () => reply(200, { id: "gm-1", threadId: "th-1" });
  calls = [];
  contacts = 0;
  chat.mockReset().mockResolvedValue(email);
  app = createApp(pool, chat, embedder, { config, fetch: fakeFetch });
  alice = await signedIn(app, "alice@test.dev");
  await prepare(alice);
});
afterAll(() => pool.end());

async function prepare(agent: Agent) {
  await agent.put("/api/resume").send({ filename: "r.pdf", profile }).expect(200);
  await agent.put("/api/drafts/sender").send({ name: "Jordan" }).expect(200);
  await agent.post("/api/ranking").send({ goal: "Find a software internship." }).expect(200);
}

async function startConnect(agent: Agent) {
  const res = await agent.post("/api/gmail/connect").expect(200);
  const url = new URL(res.body.url);
  const cookie = (res.headers["set-cookie"] as unknown as string[])[0]!;
  return { url, state: url.searchParams.get("state")!, cookie };
}
/** Arrives like Google's redirect does: with the state cookie and no session cookie. */
const callback = (cookie: string, query: string) =>
  request(app).get(`/api/gmail/callback?${query}`).set("Cookie", cookie.split(";")[0]!);
async function connect(agent: Agent = alice) {
  const { state, cookie } = await startConnect(agent);
  const res = await callback(cookie, `state=${state}&code=abc`).expect(303);
  return res.headers.location as string;
}

async function approvedDraft(agent: Agent = alice, address?: string): Promise<Draft> {
  contacts += 1;
  const contact = await agent
    .post("/api/contacts")
    .send({ name: "Priya Raman", email: address ?? `priya${contacts}@acme-mail.dev`, role: "Recruiter", company: "Acme" })
    .expect(201);
  const { draft } = (await agent.post("/api/drafts/generate").send({ contactId: contact.body.id, purpose: "internship" }).expect(200)).body;
  return (await agent.post(`/api/drafts/${draft.id}/approve`).send({ version: draft.version }).expect(200)).body.draft;
}
const send = (draft: Draft, extra: object = {}, agent: Agent = alice) =>
  agent
    .post(`/api/gmail/send/${draft.id}`)
    .send({ version: draft.version, sender: "alice@gmail-test.dev", recipient: draft.recipientEmail, ...extra });
const gmail = async (agent: Agent = alice) => (await agent.get("/api/gmail").expect(200)).body;
const draftNow = async (id: number) =>
  (await alice.get("/api/drafts").expect(200)).body.drafts.find((d: Draft) => d.id === id);
const row = async () => (await pool.query("SELECT * FROM gmail_connections")).rows[0];
const expire = () => pool.query("UPDATE gmail_connections SET access_expires_at = now()");

describe("settings, encryption and message format", () => {
  it("is off without settings and rejects partial or unsafe ones", () => {
    expect(gmailConfig({})).toBeNull();
    const env = { GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
    expect(gmailConfig(env)?.dailyLimit).toBe(20);
    expect(() => gmailConfig({ GOOGLE_CLIENT_ID: "a" })).toThrow(/all of/);
    expect(() => gmailConfig({ ...env, TOKEN_ENCRYPTION_KEY: "short" })).toThrow(/32/);
    expect(() => gmailConfig({ ...env, GOOGLE_REDIRECT_URI: "http://evil.example/api/gmail/callback" })).toThrow(/HTTPS/);
    expect(() => gmailConfig({ ...env, GMAIL_DAILY_LIMIT: "500" })).toThrow(/1 to 50/);
  });

  it("detects tampering, a wrong key and a value moved to another user", () => {
    const stored = encrypt(config.key, "secret", "gmail:1:refresh");
    expect(stored).not.toContain("secret");
    expect(encrypt(config.key, "secret", "gmail:1:refresh")).not.toBe(stored);
    expect(decrypt(config.key, stored, "gmail:1:refresh")).toBe("secret");
    expect(() => decrypt(config.key, stored, "gmail:2:refresh")).toThrow();
    expect(() => decrypt(randomBytes(32), stored, "gmail:1:refresh")).toThrow();
    expect(() => decrypt(config.key, `${stored.slice(0, -4)}AAAA`, "gmail:1:refresh")).toThrow();
  });

  it("keeps user text out of the headers and preserves non-ASCII text", () => {
    const raw = buildRawMessage({
      from: "a@b.dev",
      to: "c@d.dev",
      subject: `Hi\r\nBcc: x@y.dev ${"é".repeat(60)}`,
      body: "Café\nBcc: z@y.dev",
      messageId: "<1@outreachai.local>",
    });
    const [head, content] = Buffer.from(raw, "base64url").toString().split("\r\n\r\n") as [string, string];
    expect(head).not.toMatch(/^Bcc:/m);
    expect(head.split("\r\n").every((line) => line.length <= 76)).toBe(true);
    const subject = [...head.matchAll(/\?B\?([^?]*)\?=/g)].map((m) => Buffer.from(m[1]!, "base64").toString()).join("");
    expect(subject).toBe(`Hi Bcc: x@y.dev ${"é".repeat(60)}`);
    expect(Buffer.from(content, "base64").toString()).toBe("Café\r\nBcc: z@y.dev");
  });

  it.each(["a@b.dev,c@d.dev", "a@b.dev\r\nBcc: c@d.dev", "A <a@b.dev>", "nobody", "x@sample.example", "x@example.com"])(
    "will not address real mail to %j",
    (address) => expect(recipientProblem(address)).not.toBeNull(),
  );
});

describe("connecting Gmail", () => {
  it("asks only for identity and sending, with state and PKCE", async () => {
    const { url, cookie } = await startConnect(alice);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toBe(`openid email ${SEND_SCOPE}`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(url.toString()).not.toContain("test-secret");
  });

  it("stores encrypted tokens and never returns them", async () => {
    expect(await connect()).toBe("/?gmail=connected");
    const stored = await row();
    expect(JSON.stringify(stored)).not.toMatch(/refresh-g-alice|access-/);
    const status = await gmail();
    expect(status.account).toEqual({ email: "alice@gmail-test.dev", needsReconnect: false, canTrack: false });
    expect(JSON.stringify(status)).not.toMatch(/token|secret|v1\./i);
    expect((calls[0]!.body as URLSearchParams).get("code_verifier")).toBeTruthy();
  });

  it("refuses a callback that is replayed, forged, expired or from another browser", async () => {
    const first = await startConnect(alice);
    const expired = "/?gmail=expired";
    expect((await request(app).get(`/api/gmail/callback?state=${first.state}&code=a`)).headers.location).toBe(expired);
    expect((await callback("outreach_gmail_state=wrong", `state=${first.state}&code=a`)).headers.location).toBe(expired);
    expect((await callback(first.cookie, "state=forged&code=a")).headers.location).toBe(expired);
    await callback(first.cookie, `state=${first.state}&code=a`);
    expect((await callback(first.cookie, `state=${first.state}&code=a`)).headers.location).toBe(expired);

    const late = await startConnect(alice);
    await pool.query("UPDATE gmail_oauth_states SET expires_at = now()");
    expect((await callback(late.cookie, `state=${late.state}&code=a`)).headers.location).toBe(expired);
    expect(calls).toHaveLength(1);
  });

  it("refuses the callback after logout", async () => {
    const { state, cookie } = await startConnect(alice);
    await alice.post("/api/auth/logout").expect(204);
    expect((await callback(cookie, `state=${state}&code=a`)).headers.location).toBe("/?gmail=expired");
    expect(await row()).toBeUndefined();
  });

  it("stores nothing when consent is cancelled, partial or untrustworthy", async () => {
    const a = await startConnect(alice);
    expect((await callback(a.cookie, `state=${a.state}&error=access_denied`)).headers.location).toBe("/?gmail=cancelled");
    account.scope = "openid email";
    expect(await connect()).toBe("/?gmail=no_permission");
    account.scope = SEND_SCOPE;
    account.aud = "someone-else";
    expect(await connect()).toBe("/?gmail=failed");
    tokenHandler = () => reply(400, { error: "invalid_grant" });
    expect(await connect()).toBe("/?gmail=failed");
    expect(await row()).toBeUndefined();
  });

  it("disconnects, revokes and reconnects", async () => {
    await connect();
    expect((await alice.delete("/api/gmail").expect(200)).body).toEqual({ revoked: true });
    expect((await gmail()).account).toBeNull();
    const draft = await approvedDraft();
    await send(draft).expect(409);
    await connect();
    await send(draft).expect(200);
  });

  it("is not reconnected by a callback that was still running when you disconnected", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    tokenHandler = () => held.then(grant);
    const { state, cookie } = await startConnect(alice);
    const pending = callback(cookie, `state=${state}&code=a`).then((r) => r.headers.location);
    await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 });
    await alice.delete("/api/gmail").expect(200);
    release();
    expect(await pending).toBe("/?gmail=cancelled");
    expect(await row()).toBeUndefined();
    expect(calls.at(-1)!.url).toMatch(/revoke$/);
  });

  it("does not revoke a Google account another user still has connected", async () => {
    await connect();
    const bob = await signedIn(app, "bob@test.dev");
    await connect(bob);
    expect((await bob.delete("/api/gmail").expect(200)).body).toEqual({ revoked: false });
    expect((await gmail()).account).not.toBeNull();
  });

  it("revokes the old account when switching", async () => {
    await connect();
    account = { ...account, sub: "g-second", email: "second@gmail-test.dev" };
    await connect();
    expect(calls.filter((c) => c.url.endsWith("/revoke")).map((c) => c.body.get("token"))).toEqual(["refresh-g-alice"]);
  });

  it("refreshes an expired access token", async () => {
    await connect();
    await expire();
    const draft = await approvedDraft();
    await send(draft).expect(200);
    expect(calls.map((c) => c.url.split("/").at(-1))).toEqual(["token", "token", "send"]);
    expect((calls[1]!.body as URLSearchParams).get("grant_type")).toBe("refresh_token");
  });

  it("asks to reconnect when access was revoked, without sending", async () => {
    await connect();
    await expire();
    tokenHandler = () => reply(400, { error: "invalid_grant" });
    const draft = await approvedDraft();
    const { body } = await send(draft).expect(200);
    expect(body.send).toMatchObject({ status: "failed", error: expect.stringMatching(/Reconnect.*Nothing was sent/) });
    expect((await gmail()).account.needsReconnect).toBe(true);
    expect((await draftNow(draft.id)).status).toBe("approved");
    expect(sendCalls()).toHaveLength(0);
  });

  it("reports when Gmail is not set up", async () => {
    app = createApp(pool, chat, embedder, { config: null, fetch: fakeFetch });
    const bob = await signedIn(app, "bob@test.dev");
    expect((await gmail(bob)).configured).toBe(false);
    await bob.post("/api/gmail/connect").expect(503);
    await bob.post("/api/gmail/send/1").send({}).expect(503);
  });
});

describe("sending", () => {
  beforeEach(async () => void (await connect()));

  it("sends exactly the approved text and records the Gmail id", async () => {
    const draft = await approvedDraft();
    const { send: result } = (await send(draft).expect(200)).body;
    expect(result).toMatchObject({ status: "sent", gmailMessageId: "gm-1", recipientEmail: draft.recipientEmail });
    const mime = Buffer.from((sendCalls()[0]!.body as { raw: string }).raw, "base64url").toString();
    expect(mime).toContain(`To: ${draft.recipientEmail}\r\n`);
    expect(mime).toContain(`Message-ID: ${result.messageId}`);
    expect(await draftNow(draft.id)).toMatchObject({ status: "sent" });
    expect((await alice.get("/api/drafts")).body.sent).toEqual([]); // not the simulated mailbox
  });

  it("sends only what was approved and shown", async () => {
    const draft = await approvedDraft();
    await send(draft, { sender: "other@gmail-test.dev" }).expect(409);
    await send(draft, { recipient: "other@acme-mail.dev" }).expect(409);
    await send(draft, { version: draft.version - 1 }).expect(409);
    const edited = (
      await alice.put(`/api/drafts/${draft.id}`).send({ version: draft.version, subject: "New", body: "Changed" }).expect(200)
    ).body.draft;
    await send(edited).expect(409);
    await send(draft).expect(409);
    expect(sendCalls()).toHaveLength(0);
  });

  it("requires login, CSRF protection and ownership", async () => {
    const draft = await approvedDraft();
    await request(app).post(`/api/gmail/send/${draft.id}`).set(csrf).send({}).expect(401);
    await send(draft).set("X-OutreachAI-CSRF", "0").expect(403);
    const bob = await signedIn(app, "bob@test.dev");
    account = { ...account, sub: "g-bob", email: "bob@gmail-test.dev" };
    await connect(bob);
    await send(draft, { sender: "bob@gmail-test.dev" }, bob).expect(404);
    await send(draft, {}, alice).expect(200);
    expect(await gmail(bob)).toMatchObject({ sends: [], usedToday: 0, account: { email: "bob@gmail-test.dev" } });
    const [mine] = (await gmail()).sends;
    await pool.query("UPDATE gmail_sends SET status = 'uncertain'");
    await bob.post(`/api/gmail/sends/${mine.id}/resolve`).send({ wasSent: false }).expect(404);
    await bob.delete("/api/gmail").expect(200);
    expect((await gmail()).account).not.toBeNull();
  });

  it("sends once when clicked many times at once, and not again later", async () => {
    const draft = await approvedDraft();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    sendHandler = () => held.then(() => reply(200, { id: "gm-1" }));
    const requests = [send(draft), send(draft), send(draft)].map((r) => r.then((res) => res.status));
    await vi.waitFor(() => expect(sendCalls()).toHaveLength(1), { timeout: 5000 });

    // While it is in flight the draft is locked.
    const current = await draftNow(draft.id);
    expect(current.status).toBe("sending");
    for (const path of ["approve", "reject", "send", "regenerate"]) {
      await alice.post(`/api/drafts/${draft.id}/${path}`).send({ version: current.version }).expect(409);
    }
    await alice.put(`/api/drafts/${draft.id}`).send({ version: current.version, subject: "x", body: "y" }).expect(409);
    await alice.delete(`/api/drafts/${draft.id}?version=${current.version}`).expect(409);
    await send(current).expect(409);

    release();
    expect((await Promise.all(requests)).sort()).toEqual([200, 409, 409]);
    await send(draft).expect(409);
    expect(sendCalls()).toHaveLength(1);
  });

  it("has a database rule against a second live attempt", async () => {
    await send(await approvedDraft()).expect(200);
    await expect(
      pool.query(
        `INSERT INTO gmail_sends (user_id, draft_id, sender_email, recipient_name, recipient_email, subject, body, message_id)
         SELECT user_id, draft_id, sender_email, recipient_name, recipient_email, subject, body, 'other' FROM gmail_sends`,
      ),
    ).rejects.toThrow(/unique/);
  });

  it.each([400, 401, 403, 429])("treats HTTP %i as not sent and keeps the approval", async (status) => {
    sendHandler = () => reply(status, { error: { message: "secret detail" } });
    const draft = await approvedDraft();
    const { send: result } = (await send(draft).expect(200)).body;
    expect(result).toMatchObject({ status: "failed", error: expect.stringContaining("Nothing was sent") });
    expect(result.error).not.toContain("secret detail");
    const current = await draftNow(draft.id);
    expect(current.status).toBe("approved");
    expect(sendCalls()).toHaveLength(1); // no automatic retry
    sendHandler = () => reply(200, { id: "gm-2" });
    expect((await send(current).expect(200)).body.send.status).toBe("sent");
  });

  it("treats a refused connection as not sent", async () => {
    sendHandler = networkError("ECONNREFUSED");
    expect((await send(await approvedDraft())).body.send.status).toBe("failed");
  });

  it.each([
    ["a server error", () => reply(500)],
    ["a gateway timeout", () => reply(504)],
    ["a dropped connection", networkError("ECONNRESET")],
    ["no answer in time", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
    ["a success with no id", () => new Response("<html>")],
  ])("never retries or unlocks after %s", async (_label, handler) => {
    sendHandler = handler;
    const draft = await approvedDraft();
    expect((await send(draft).expect(200)).body.send.status).toBe("uncertain");
    const current = await draftNow(draft.id);
    expect(current.status).toBe("sending");
    await send(current).expect(409);
    await alice.delete(`/api/drafts/${draft.id}?version=${current.version}`).expect(409);
    expect(sendCalls()).toHaveLength(1);
  });

  it("lets the user settle an uncertain email either way", async () => {
    sendHandler = () => reply(503);
    const first = await approvedDraft();
    const a = (await send(first)).body.send;
    await alice.post(`/api/gmail/sends/${a.id}/resolve`).send({ wasSent: true }).expect(200);
    expect((await draftNow(first.id)).status).toBe("sent");
    await alice.post(`/api/gmail/sends/${a.id}/resolve`).send({ wasSent: false }).expect(404);

    const second = await approvedDraft();
    const b = (await send(second)).body.send;
    await alice.post(`/api/gmail/sends/${b.id}/resolve`).send({ wasSent: false }).expect(200);
    const current = await draftNow(second.id);
    expect(current.status).toBe("draft"); // needs approval again
    await send(current).expect(409);
  });

  it("settles attempts abandoned by a crash", async () => {
    sendHandler = () => reply(500);
    const before = await approvedDraft();
    const during = await approvedDraft();
    await send(before);
    await send(during);
    await pool.query("UPDATE gmail_sends SET status = 'pending', updated_at = now() - interval '5 minutes' WHERE draft_id = $1", [before.id]);
    await pool.query("UPDATE gmail_sends SET status = 'sending', updated_at = now() - interval '5 minutes' WHERE draft_id = $1", [during.id]);
    const { sends } = await gmail();
    expect(sends.map((s: { status: string }) => s.status).sort()).toEqual(["failed", "uncertain"]);
    expect((await draftNow(before.id)).status).toBe("approved");
    expect((await draftNow(during.id)).status).toBe("sending");
  });

  it("cannot be declared unsent while the request is still running", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    sendHandler = () => held.then(() => reply(200, { id: "late" }));
    const draft = await approvedDraft();
    const pending = send(draft).then((r) => r.body.send.status);
    await vi.waitFor(() => expect(sendCalls()).toHaveLength(1), { timeout: 5000 });
    await pool.query("UPDATE gmail_sends SET updated_at = now() - interval '1 hour'"); // as after sleep
    const [attempt] = (await gmail()).sends;
    expect(attempt.status).toBe("sending");
    await alice.post(`/api/gmail/sends/${attempt.id}/resolve`).send({ wasSent: false }).expect(404);
    release();
    expect(await pending).toBe("sent");
  });

  it("asks again before resending something you marked as not sent", async () => {
    sendHandler = () => reply(503);
    const draft = await approvedDraft();
    const { send: attempt } = (await send(draft)).body;
    await alice.post(`/api/gmail/sends/${attempt.id}/resolve`).send({ wasSent: false }).expect(200);
    const current = await draftNow(draft.id);
    const again = (await alice.post(`/api/drafts/${draft.id}/approve`).send({ version: current.version })).body.draft;
    expect((await send(again).expect(409)).body.repeat).toBe(true);
  });

  it("limits real emails per day, counting uncertain ones but not failures", async () => {
    sendHandler = () => reply(429);
    await send(await approvedDraft());
    sendHandler = () => reply(500);
    await send(await approvedDraft());
    sendHandler = () => reply(200, { id: "gm" });
    await send(await approvedDraft()).expect(200);
    const last = [await approvedDraft(), await approvedDraft()];
    const results = await Promise.all(last.map((d) => send(d)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
  });

  it("asks again before emailing the same person twice", async () => {
    const first = await approvedDraft(alice, "lee@acme-mail.dev");
    await send(first).expect(200);
    const contactId = (await alice.get("/api/contacts")).body[0].id;
    let { draft } = (await alice.post("/api/drafts/generate").send({ contactId, purpose: "networking" }).expect(200)).body;
    draft = (await alice.post(`/api/drafts/${draft.id}/approve`).send({ version: draft.version })).body.draft;
    expect((await send(draft).expect(409)).body.repeat).toBe(true);
    await send(draft, { repeat: true }).expect(200);
  });

  it("refuses fictional sample addresses", async () => {
    await send(await approvedDraft(alice, "sam@northwind.example")).expect(400);
    expect(sendCalls()).toHaveLength(0);
  });

  it("leaves simulated sending working, with no call to Google", async () => {
    const draft = await approvedDraft();
    calls = [];
    await alice.post(`/api/drafts/${draft.id}/send`).send({ version: draft.version }).expect(200);
    await send(draft).expect(409);
    expect(calls).toEqual([]);
    expect((await alice.get("/api/drafts")).body.sent).toHaveLength(1);
    expect((await gmail()).sends).toEqual([]);
  });

  it("never logs a token when something unexpected breaks", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    sendHandler = () => reply(500);
    await send(await approvedDraft());
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/access-|refresh-|test-secret/);
    log.mockRestore();
  });

  it("keeps the session and password flow separate from Gmail", async () => {
    await alice.delete("/api/gmail").expect(200);
    await alice.post("/api/auth/login").send({ email: "alice@test.dev", password }).expect(200);
  });
});
