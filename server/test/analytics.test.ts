import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getAnalytics } from "../src/analytics/query.js";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { listConversations } from "../src/tracking/repository.js";
import { createTestPool, signedIn } from "./helpers.js";

const pool = createTestPool();
let app: ReturnType<typeof createApp>; // new each time: rate limits are per app
type Agent = Awaited<ReturnType<typeof signedIn>>;
let alice: Agent;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  app = createApp(pool, async () => "", { model: "t", embed: async () => [] }, { config: null, fetch });
  alice = await signedIn(app, "alice@test.dev"); // user 1
});
afterAll(() => pool.end());

type Seed = {
  user?: number;
  company?: string;
  sent?: string[]; // ISO times of confirmed sends
  replies?: string[];
  other?: { kind: "auto" | "bounce"; at: string }[];
  checked?: boolean;
  uncertain?: boolean;
  set?: string; // extra SQL assignments on the conversation
};
let n = 0;

/** One contact, its conversation, emails and incoming messages. */
async function seed(o: Seed = {}) {
  n += 1;
  const user = o.user ?? 1;
  const email = `p${n}@acme-mail.dev`;
  const contact = (
    await pool.query(
      "INSERT INTO contacts (user_id, name, email, company, created_at) VALUES ($1,'P',$2,$3,'2026-03-01T12:00Z') RETURNING id",
      [user, email, o.company ?? "Acme"],
    )
  ).rows[0].id;
  const id = (
    await pool.query(
      `INSERT INTO conversations (user_id, account_email, thread_id, contact_id, recipient_name, recipient_email, company, subject, checked_at)
       VALUES ($1,'me@x.dev',$2,$3,'P',$4,$5,'s',$6) RETURNING id`,
      [user, `t${n}`, contact, email, o.company ?? "Acme", o.checked === false ? null : new Date()],
    )
  ).rows[0].id as number;
  const sends = o.sent ?? ["2026-03-02T12:00:00Z"];
  for (const [i, at] of sends.entries()) {
    await pool.query(
      `INSERT INTO gmail_sends (user_id, sender_email, recipient_name, recipient_email, subject, body, message_id, status, sent_at, conversation_id)
       VALUES ($1,'me@x.dev','P',$2,'s','b',$3,$4,$5,$6)`,
      [user, email, `<${n}-${i}@x>`, o.uncertain ? "uncertain" : "sent", o.uncertain ? null : at, id],
    );
  }
  const incoming = [...(o.replies ?? []).map((at) => ({ kind: "reply", at })), ...(o.other ?? [])];
  for (const [i, m] of incoming.entries()) {
    await pool.query(
      `INSERT INTO replies (user_id, conversation_id, gmail_message_id, from_email, kind, received_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [user, id, `r${n}-${i}`, email, m.kind, m.at],
    );
  }
  if (o.set) await pool.query(`UPDATE conversations SET ${o.set} WHERE id = $1`, [id]);
  return { id, contact };
}

const get = async (query = "", agent = alice) => (await agent.get(`/api/analytics${query}`).expect(200)).body;

describe("analytics", () => {
  it("handles an account with no data", async () => {
    const body = await get();
    expect(Object.values(body.summary)).toEqual(Array(13).fill(0));
    expect(body).toMatchObject({ activity: [], statuses: [], companies: [], funnel: { contacts: 0, replied: 0 } });
    expect(body.stages).toEqual([0, 1, 2].map((followUps) => ({ followUps, conversations: 0, replied: 0 })));
  });

  it("counts conversations once however many emails and replies they hold", async () => {
    await seed({ replies: ["2026-03-03T00:00:00Z", "2026-03-04T00:00:00Z", "2026-03-05T00:00:00Z"] });
    await seed({ sent: ["2026-03-02T00:00:00Z", "2026-03-10T00:00:00Z"], replies: ["2026-03-11T00:00:00Z"] });
    await seed({ sent: ["2026-03-02T00:00:00Z", "2026-03-10T00:00:00Z", "2026-03-18T00:00:00Z"] });
    await seed({ other: [{ kind: "bounce", at: "2026-03-02T13:00:00Z" }] });
    await seed({ other: [{ kind: "auto", at: "2026-03-02T13:00:00Z" }] });
    await seed({ checked: false });
    await seed({ uncertain: true });
    const { summary, stages, funnel } = await get();
    expect(summary).toMatchObject({
      totalContacts: 7,
      contacted: 6, // the uncertain one is not a confirmed email
      tracked: 5,
      replied: 2,
      bounced: 1,
      followedUp: 2,
      repliedAfterFollowUp: 1,
      emailsSent: 9,
      followUpsSent: 3,
      repliesReceived: 4,
      uncertain: 1,
      awaitingReply: 3,
    });
    expect(stages).toEqual([
      { followUps: 0, conversations: 5, replied: 1 },
      { followUps: 1, conversations: 2, replied: 1 },
      { followUps: 2, conversations: 1, replied: 0 },
    ]);
    expect(funnel).toEqual({ contacts: 7, drafted: 6, emailed: 6, replied: 2 });
  });

  it("filters by date in the viewer's time zone, including both end days", async () => {
    // 02:00 UTC on 10 March is still 9 March in New York.
    await seed({ sent: ["2026-03-10T02:00:00Z"], replies: ["2026-03-20T12:00:00Z"] });
    await seed({ sent: ["2026-03-11T12:00:00Z"] });
    const ny = "tz=America/New_York";
    expect((await get(`?from=2026-03-09&to=2026-03-09&${ny}`)).summary).toMatchObject({ contacted: 1, emailsSent: 1, repliesReceived: 0, replied: 1 });
    expect((await get("?from=2026-03-09&to=2026-03-09")).summary.contacted).toBe(0);
    expect((await get(`?from=2026-03-20&to=2026-03-20&${ny}`)).summary).toMatchObject({ contacted: 0, repliesReceived: 1 });
    const week = await get(`?from=2026-03-08&to=2026-03-12&${ny}`);
    expect(week.bucket).toBe("day");
    expect(week.activity.map((a: { date: string; emails: number }) => `${a.date}:${a.emails}`)).toEqual([
      "2026-03-08:0", "2026-03-09:1", "2026-03-10:0", "2026-03-11:1", "2026-03-12:0",
    ]);
  });

  it("does not call a send a follow-up before it has been placed in a conversation", async () => {
    for (const id of ["a", "b"]) {
      await pool.query(
        `INSERT INTO gmail_sends (user_id, sender_email, recipient_name, recipient_email, subject, body, message_id, status, sent_at)
         VALUES (1, 'me@x.dev', 'P', 'p@acme-mail.dev', 's', 'b', $1, 'sent', now())`,
        [`<loose-${id}@x.dev>`],
      );
    }
    // Directly, because the route adopts such sends first: one can still finish in between.
    const { summary } = await getAnalytics(pool, 1, { from: null, to: null, timeZone: "UTC" });
    expect(summary).toMatchObject({ emailsSent: 2, followUpsSent: 0 });
  });

  it("groups long ranges by week and month", async () => {
    await seed();
    expect((await get("?from=2026-01-01&to=2026-04-30")).bucket).toBe("week");
    const year = await get("?from=2025-05-01&to=2026-04-30");
    expect(year.bucket).toBe("month");
    expect(year.activity).toHaveLength(12);
    expect(year.activity.reduce((sum: number, a: { emails: number }) => sum + a.emails, 0)).toBe(1);
  });

  it("agrees with the Tracking tab about every status", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    await seed({ sent: [ago(1)] });
    await seed({ sent: [ago(20)] });
    await seed({ sent: [ago(20)], replies: [ago(2)] });
    await seed({ sent: [ago(20)], set: "closed_at = now()" });
    await seed({ sent: [ago(20)], set: "dismissed_at = now()" });
    await seed({ sent: [ago(20)], set: "postponed_until = now() + interval '1 day'" });
    await seed({ sent: [ago(20)], set: "postponed_until = now() - interval '1 day'" });
    await seed({ sent: [ago(20)], set: "manual_outbound_at = now()" });
    await seed({ sent: [ago(20)], set: "thread_id = NULL" });
    await seed({ sent: [ago(20)], set: "unavailable = true" });
    await seed({ sent: [ago(60), ago(40), ago(20)] });
    await seed({ sent: [ago(20)], other: [{ kind: "bounce", at: ago(19) }] });
    await seed({ uncertain: true });
    const drafted = await seed({ sent: [ago(20)] });
    await pool.query(
      `INSERT INTO email_drafts (user_id, contact_id, recipient_name, recipient_email, purpose, subject, body, follow_up_of)
       VALUES (1,$1,'P','p@acme-mail.dev','networking','s','b',$2)`,
      [drafted.contact, drafted.id],
    );
    const expected: Record<string, number> = {};
    for (const c of await listConversations(pool, 1)) if (c.sentCount > 0) expected[c.status] = (expected[c.status] ?? 0) + 1;
    const rows = (await get()).statuses as { status: string; count: number }[];
    // Uncertain-only conversations have no confirmed send date, so they are reported separately.
    delete expected.uncertain;
    expect(Object.fromEntries(rows.map((r) => [r.status, r.count]))).toEqual(expected);
    expect(Object.keys(expected).length).toBeGreaterThanOrEqual(6);
  });

  it("lists companies only when there is enough to compare", async () => {
    await seed({ company: "Globex", replies: ["2026-03-03T00:00:00Z"] });
    await seed({ company: "globex" });
    await seed({ company: "Globex" });
    await seed({ company: "Initech" });
    await seed({ company: "" });
    expect((await get()).companies).toEqual([{ company: "Globex", tracked: 3, replied: 1 }]);
  });

  it("never includes another user's data, or anyone's addresses", async () => {
    const bob = await signedIn(app, "bob@test.dev");
    for (let i = 0; i < 3; i += 1) await seed({ user: 2, company: "Secretco", replies: ["2026-03-03T00:00:00Z"] });
    const mine = await get();
    expect(mine.summary).toMatchObject({ totalContacts: 0, contacted: 0, repliesReceived: 0 });
    expect(mine.activity).toEqual([]);
    const theirs = await get("", bob);
    expect(theirs.summary.contacted).toBe(3);
    expect(JSON.stringify(theirs)).not.toContain("@");
  });

  it("requires a signed-in user", async () => {
    await request(app).get("/api/analytics").expect(401);
  });

  it.each([
    "?from=yesterday",
    "?from=2026-02-30",
    "?from=2026-03-10&to=2026-03-01",
    "?tz=Mars/Olympus",
    "?tz=%2B05:00",
    "?tz=UTC'%3BDROP TABLE users--",
    "?from=1900-01-01",
    "?from=2026-03-01&from=2026-03-02",
    "?userId=2",
  ])("rejects %s", async (query) => {
    await alice.get(`/api/analytics${query}`).expect(400);
  });
});
