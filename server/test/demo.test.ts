import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { cookieName } from "../src/auth/session.js";
import { migrate } from "../src/db/migrate.js";
import { sampleChat, sampleEmbedder } from "../src/demo/ai.js";
import { demoDatabaseUrl, demoGmailConfig } from "../src/demo/config.js";
import { createDemoGmail } from "../src/demo/gmail.js";
import { seedDemo } from "../src/demo/seed.js";
import { serverSettings } from "../src/env.js";
import { recipientProblem } from "../src/gmail/message.js";
import { createTestPool, signedIn } from "./helpers.js";

const pool = createTestPool();
beforeAll(() => migrate(pool));
beforeEach(() => pool.query("TRUNCATE users RESTART IDENTITY CASCADE"));
afterAll(() => pool.end());

function demoApp() {
  const gmail = createDemoGmail(pool);
  return createApp(pool, sampleChat, sampleEmbedder, { config: demoGmailConfig, fetch: gmail.fetch }, "", {
    demo: { gmail, sampleAi: true },
  });
}

/** A sent conversation, without going through the whole workflow. */
async function conversation(userId: number) {
  const { rows } = await pool.query(
    `INSERT INTO conversations (user_id, account_email, thread_id, recipient_name, recipient_email, subject)
     VALUES ($1, 'me@x.example', 'thread-1', 'P', 'p@acme.example', 's') RETURNING id`,
    [userId],
  );
  await pool.query(
    `INSERT INTO gmail_sends (user_id, sender_email, recipient_name, recipient_email, subject, body, message_id, status,
       gmail_thread_id, sent_at, conversation_id)
     VALUES ($1, 'me@x.example', 'P', 'p@acme.example', 's', 'b', '<demo-test@x.example>', 'sent', 'thread-1', now(), $2)`,
    [userId, rows[0].id],
  );
  return rows[0].id as number;
}

describe("demo safety", () => {
  it("uses its own session cookie, so it does not sign the real app out", () => {
    expect(cookieName({ DEMO_MODE: "1" })).not.toBe(cookieName({}));
  });

  it("only allows reserved, undeliverable addresses", () => {
    expect(recipientProblem("a@acme.example", true)).toBeNull();
    expect(recipientProblem("a@gmail.com", true)).not.toBeNull();
    // and outside demo mode the fictional ones are still refused for real email
    expect(recipientProblem("a@acme.example")).not.toBeNull();
  });

  it("refuses to use or erase a database that is not a demo database", async () => {
    expect(() => demoDatabaseUrl({ DEMO_DATABASE_URL: "postgres://u:p@localhost/outreachai" })).toThrow(/_demo/);
    expect(demoDatabaseUrl({ DATABASE_URL: "postgres://u:p@localhost/outreachai" })).toMatch(/\/outreachai_demo$/);
    await expect(seedDemo(pool)).rejects.toThrow(/not a demo database/);
  });

  it("the pretend Gmail answers Google's addresses without any network", async () => {
    const gmail = createDemoGmail(pool);
    const sent = await gmail.fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", body: "{}" });
    expect(await sent.json()).toMatchObject({ id: expect.stringMatching(/^demo-msg-/) });
    expect((await gmail.fetch("https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=old.0")).status).toBe(404);
  });

  it("is off unless asked for, and listens beyond this computer only inside a container", () => {
    expect(serverSettings({})).toMatchObject({ demo: false, sampleAi: false, host: "127.0.0.1", staticDir: null });
    expect(serverSettings({ IN_CONTAINER: "1" }).host).toBe("0.0.0.0");
    expect(() => serverSettings({ PORT: "abc" })).toThrow();
  });
});

describe("demo routes", () => {
  it("do not exist in the normal app", async () => {
    const app = createApp(pool, sampleChat, sampleEmbedder, { config: null, fetch });
    expect((await request(app).get("/api/config")).body).toEqual({ demo: false, sampleAi: false });
    const agent = await signedIn(app, "normal@test.dev");
    const response = await agent.post("/api/demo/reply").set("X-OutreachAI-CSRF", "1").send({ conversationId: 1 });
    expect(response.status).toBe(404);
  });

  it("require sign-in and only simulate replies for your own conversation", async () => {
    const app = demoApp();
    const alice = await signedIn(app, "alice@test.dev");
    const bob = await signedIn(app, "bob@test.dev");
    const id = await conversation(1);
    const reply = (agent: typeof alice, body: object) => agent.post("/api/demo/reply").set("X-OutreachAI-CSRF", "1").send(body);

    expect((await request(app).post("/api/demo/reply").set("X-OutreachAI-CSRF", "1").send({ conversationId: id })).status).toBe(401);
    expect((await reply(bob, { conversationId: id })).status).toBe(404);
    expect((await reply(alice, { conversationId: "1" })).status).toBe(400);
    expect((await reply(alice, { conversationId: id })).status).toBe(204);
    expect((await request(app).post("/api/demo/reply").send({ conversationId: id })).status).toBe(403); // no CSRF header
  });
});

describe("serving the web app", () => {
  it("serves built files with security headers, and nothing outside the folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "outreach-static-"));
    writeFileSync(join(dir, "index.html"), "<title>OutreachAI</title>");
    const app = createApp(pool, sampleChat, sampleEmbedder, { config: null, fetch }, "", { staticDir: dir });
    const page = await request(app).get("/");
    expect(page.text).toContain("OutreachAI");
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(page.headers["content-security-policy"]).not.toContain("upgrade-insecure-requests");
    expect((await request(app).get("/..%2f..%2fetc%2fpasswd")).status).not.toBe(200);
    expect((await request(app).get("/api/contacts")).status).toBe(401);
  });
});
