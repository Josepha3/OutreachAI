import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures, goal, quality } from "../scripts/ranking-fixtures.js";
import { createOllamaEmbedder, type Embedder } from "../src/ai/embed.js";
import { AiError } from "../src/ai/ollama.js";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { insertContacts } from "../src/import/repository.js";
import { saveEmbeddings } from "../src/ranking/repository.js";
import { cosine, familiesOf, normalise, rank, readGoal } from "../src/ranking/score.js";
import type { Profile } from "../src/resume/schema.js";
import { createTestPool, csrf, signedIn } from "./helpers.js";

const profile: Profile = {
  version: 1,
  technicalSkills: ["Docker"],
  programmingLanguages: ["Python"],
  frameworks: ["React"],
  interests: ["data platforms"],
  education: [{ school: "Lakeside State University", degree: "", field: "Computer Science", dates: "" }],
  experience: [{ title: "Intern", organization: "Brightpeak", dates: "", highlights: [] }],
  projects: [],
};
const person = (id: number, role: string, company = "", name = `P${id}`) => ({ id, name, email: `p${id}@x.example`, role, company });
const factor = (role: string, company: string, key: string, text = goal) =>
  rank([person(1, role, company)], text, profile, [null])[0]!.factors.find((f) => f.factor === key)!;

describe("deterministic scoring", () => {
  it.each([
    ["Engineering Recruiter", ["recruiting"]],
    ["Sales Engineer", ["other"]],
    ["Data Engineer", ["data", "engineering"]],
    ["Wizard", []],
  ])("classifies %s", (role, families) => expect(familiesOf(role)).toEqual(families));

  it.each([
    ["Software Engineer, Recruiting Platform", ["engineering"]],
    ["HR Software Engineer", ["engineering"]],
    ["Senior Software Engineer, Finance Systems", ["engineering"]],
    ["Legal Tech Developer", ["engineering"]],
    ["SDE II", ["engineering"]],
    ["QA Analyst", ["engineering"]],
    ["Head of Product", ["product"]],
    ["Director of Product", ["product"]],
    ["Business Developer", ["other"]],
    ["Real Estate Developer", ["other"]],
    ["Civil Engineer", ["other"]],
    ["Data Engineer II", ["data", "engineering"]],
  ])("handles the title %s", (role, families) => expect(familiesOf(role)).toEqual(families));

  it("ignores what the user is leaving or ruling out", () => {
    expect(readGoal("I am moving from marketing into software engineering").wanted).toEqual(["engineering"]);
    expect(readGoal("Software engineers, not recruiters, with no sales background").wanted).toEqual(["engineering"]);
  });

  it("does not match everyday words or hyphenated phrases", () => {
    expect(factor("Engineer", "Software", "company").status).toBe("unknown");
    expect(factor("Engineer", "Acme, Incorporated", "company", "Work at Acme please").status).toBe("match");
    const go = { ...profile, programmingLanguages: ["Go"] };
    const skills = (role: string) => rank([person(1, role)], goal, go, [null])[0]!.factors[2]!.status;
    expect([skills("Go-To-Market Lead"), skills("Go Developer")]).toEqual(["unknown", "match"]);
  });

  it("reads the goal", () => {
    expect(readGoal(goal)).toEqual({ wanted: ["recruiting", "engineering"], jobSearch: true });
    expect(readGoal("Help me find a job soon").wanted).toEqual(["recruiting", "engineering"]);
    expect(readGoal("Say hello to old friends").wanted).toEqual([]);
  });

  it("separates match, mismatch and missing information", () => {
    expect(factor("Software Engineer", "", "role")).toMatchObject({ status: "match", value: 1 });
    expect(factor("Accountant", "", "role")).toMatchObject({ status: "mismatch", value: 0.1 });
    expect(factor("", "Acme", "role")).toMatchObject({ status: "unknown", value: null });
    expect(factor("Wizard", "Acme", "role").status).toBe("unknown");
    const [missing, wrong] = [person(1, "", "Acme"), person(2, "Accountant", "Acme")];
    expect(rank([wrong, missing], goal, null, [null, null]).map((r) => r.id)).toEqual([1, 2]);
  });

  it("gives no score when there is neither role nor company", () => {
    const result = rank([person(1, ""), person(2, "Accountant")], goal, profile, [null, null]);
    expect(result.map((r) => r.score)).toEqual([expect.any(Number), null]);
  });

  it("uses companies from the goal and the resume, and skills from the title", () => {
    expect(factor("Engineer", "Acme Inc.", "company", "I want to work at Acme").status).toBe("match");
    expect(factor("Engineer", "Brightpeak", "company").reason).toMatch(/resume/);
    expect(factor("Engineer", "Elsewhere", "company").status).toBe("unknown");
    expect(factor("React Developer", "", "skills").reason).toMatch(/React/);
  });

  it("never scores names or email addresses", () => {
    const [a, b] = rank([person(1, "Engineer", "", "React Recruiter"), person(2, "Engineer")], goal, profile, [null, null]);
    expect(a!.score).toBe(b!.score);
  });

  it("orders the fictional fixtures sensibly using rules alone", () => {
    const ranked = rank(fixtures.map((f, id) => ({ ...f, id })), goal, null, fixtures.map(() => null));
    expect(quality(ranked).precision).toBe(1);
    expect(quality(ranked).ndcg).toBeGreaterThan(0.9); // two titles need the embedding model
  });
});

describe("similarity", () => {
  it("computes cosine similarity", () => {
    expect(cosine([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([1, 1], [-1, -1])).toBeCloseTo(-1);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });

  it("spreads values to 0..1 without exaggerating tiny gaps", () => {
    const [zero, one, none] = normalise([0.2, 0.8, null]);
    expect(zero).toBeCloseTo(0);
    expect(one).toBeCloseTo(1);
    expect(none).toBeNull();
    expect(normalise([0.5])[0]).toBeCloseTo(0.5);
    const [low, high] = normalise([0.5, 0.51]) as number[];
    expect(high! - low!).toBeCloseTo(0.1);
  });
});

describe("embedding client", () => {
  async function withReply(status: number, body: string, work: (url: string) => Promise<void>) {
    const server = createServer((_req, res) => res.writeHead(status).end(body));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.close();
    }
  }
  const ask = (url: string) => createOllamaEmbedder({ url, model: "m", retryDelayMs: 1 }).embed(["a", "b"]);

  it("accepts one vector per input", () =>
    withReply(200, '{"embeddings":[[1,0],[0,1]]}', async (url) => expect(await ask(url)).toHaveLength(2)));

  it.each(["junk", "{}", '{"embeddings":[[1]]}', '{"embeddings":[[1,2],[1]]}', '{"embeddings":[[0],[0]]}', '{"embeddings":[["1"],["2"]]}'])(
    "rejects the reply %s",
    (body) => withReply(200, body, async (url) => void (await expect(ask(url)).rejects.toMatchObject({ status: 502 }))),
  );

  it("explains a missing model and an unreachable server", async () => {
    await withReply(404, "", async (url) => void (await expect(ask(url)).rejects.toThrow(/ollama pull m/)));
    await expect(ask("http://127.0.0.1:1")).rejects.toMatchObject({ status: 503 });
  });

  it("refuses remote servers and cloud models", () => {
    expect(() => createOllamaEmbedder({ url: "http://example.com" })).toThrow(/this computer/);
    expect(() => createOllamaEmbedder({ model: "x-cloud" })).toThrow(/local/);
  });
});

// A repeatable stand-in: engineering and recruiting words point one way, everything else another.
const vector = (text: string) => (/engineer|develop|recruit/i.test(text) ? [1, 0.1] : [0.1, 1]);
const embed = vi.fn<Embedder["embed"]>();
const embedder: Embedder = { model: "test-model", embed };
const embeddedTexts = () => embed.mock.calls.flatMap(([texts]) => texts).filter((t) => t.startsWith("Job title") || t.startsWith("Company"));

const pool = createTestPool();
let app: ReturnType<typeof createApp>;
let alice: Awaited<ReturnType<typeof signedIn>>;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  embed.mockReset().mockImplementation(async (texts) => texts.map(vector));
  embedder.model = "test-model";
  app = createApp(pool, async () => "", embedder);
  alice = await signedIn(app, "alice@test.example");
});
afterAll(() => pool.end());

const add = async (agent: typeof alice, name: string, role: string, company = "Acme") =>
  (await agent.post("/api/contacts").send({ name, email: `${name}@x.example`, role, company }).expect(201)).body.id as number;
const run = (agent: typeof alice, text = goal) => agent.post("/api/ranking").send({ goal: text });
const select = (agent: typeof alice, contactIds: number[]) => agent.put("/api/ranking/selection").send({ contactIds });
const state = async (agent: typeof alice) => (await agent.get("/api/ranking").expect(200)).body;

describe("ranking API", () => {
  it("ranks contacts, saves the goal and works without a resume", async () => {
    await add(alice, "sal", "Sales Director");
    await add(alice, "eng", "Software Engineer");
    const { body } = await run(alice).expect(200);
    expect(body.results.map((r: { name: string }) => r.name)).toEqual(["eng", "sal"]);
    expect(body.semantic).toBe(true);
    expect(body.warnings[0]).toMatch(/No saved resume/);
    expect((await state(alice)).goal).toBe(goal);
  });

  it("handles an empty contact list without calling the model", async () => {
    const { body } = await run(alice).expect(200);
    expect(body.results).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("validates the goal", async () => {
    await run(alice, "short").expect(400);
    await run(alice, "x".repeat(501)).expect(400);
    await alice.post("/api/ranking").send({ goal: 5 }).expect(400);
  });

  it("falls back to rules when the model is unavailable or invalid", async () => {
    await add(alice, "eng", "Software Engineer");
    embed.mockRejectedValue(new AiError("Ollama is not reachable.", 503));
    const { body } = await run(alice).expect(200);
    expect(body.semantic).toBe(false);
    expect(body.warnings.join()).toMatch(/rules only.*not reachable/);
    expect(body.results[0].score).toBeGreaterThan(0);
  });

  it("caches embeddings and embeds identical texts once", async () => {
    await add(alice, "a", "Software Engineer");
    await add(alice, "b", "Software Engineer");
    expect((await run(alice)).body.stats).toEqual({ embedded: 1, cached: 0 });
    expect((await run(alice)).body.stats).toEqual({ embedded: 0, cached: 2 });
    expect(embeddedTexts()).toHaveLength(1);
  });

  it("recomputes only what changed: contact, model or vector size", async () => {
    const id = await add(alice, "a", "Software Engineer");
    await add(alice, "b", "Recruiter");
    await run(alice);
    await pool.query("UPDATE contacts SET role = 'Accountant' WHERE id = $1", [id]);
    expect((await run(alice)).body.stats).toEqual({ embedded: 1, cached: 1 });
    embedder.model = "other-model";
    expect((await run(alice)).body.stats).toEqual({ embedded: 2, cached: 0 });
    embed.mockImplementation(async (texts) => texts.map((t) => [...vector(t), 1]));
    expect((await run(alice)).body.stats).toEqual({ embedded: 2, cached: 0 });
  });

  it("reflects a resume change without stale results", async () => {
    await add(alice, "a", "React Developer");
    const before = (await run(alice)).body.results[0].score;
    await alice.put("/api/resume").send({ filename: "r.pdf", profile }).expect(200);
    expect((await run(alice)).body.results[0].score).toBeGreaterThan(before);
  });

  it("removes the cache with the contact", async () => {
    const id = await add(alice, "a", "Recruiter");
    await run(alice);
    await select(alice, [id]).expect(200);
    await alice.delete(`/api/contacts/${id}`).expect(204);
    const { rows } = await pool.query("SELECT (SELECT count(*) FROM contact_embeddings) + (SELECT count(*) FROM contact_selections) AS n");
    expect(Number(rows[0].n)).toBe(0);
  });

  it("refuses a second ranking while one runs, then allows it", async () => {
    await add(alice, "a", "Recruiter");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    embed.mockImplementationOnce(async (texts) => (await gate, texts.map(vector)));
    const first = run(alice).then((res) => res);
    await vi.waitFor(() => expect(embed).toHaveBeenCalled());
    await run(alice).expect(429);
    const bob = await signedIn(app, "bob@test.example");
    await run(bob).expect(200); // other users are not blocked
    release();
    expect((await first).status).toBe(200);
    await run(alice).expect(200);
  });

  it("isolates contacts, goals, selections and cached embeddings", async () => {
    const id = await add(alice, "secret", "Recruiter");
    await run(alice);
    await select(alice, [id]).expect(200);
    const bob = await signedIn(app, "bob@test.example");
    expect(await state(bob)).toEqual({ goal: "", selected: [] });
    expect((await run(bob)).body.results).toEqual([]);
    expect((await select(bob, [id]).expect(200)).body.selected).toEqual([]);
    await select(bob, []).expect(200);
    expect((await state(alice)).selected).toEqual([id]);
  });

  it("replaces the selection and limits its size", async () => {
    const a = await add(alice, "a", "Recruiter");
    const b = await add(alice, "b", "Recruiter");
    await select(alice, [a, b]).expect(200);
    expect((await select(alice, [b])).body.selected).toEqual([b]);
    await select(alice, Array.from({ length: 51 }, (_, i) => i + 1)).expect(400);
    await select(alice, [-1]).expect(400);
  });

  it("requires a login, the CSRF header and the right account", async () => {
    await request(app).get("/api/ranking").expect(401);
    await run(request.agent(app).set(csrf)).expect(401);
    await run(alice).set("X-OutreachAI-CSRF", "0").expect(403);
    await select(alice, []).set("X-OutreachAI-CSRF", "0").expect(403);
    await run(alice).set("X-OutreachAI-User", "999").expect(412);
  });

  it("cannot write another user's embedding cache", async () => {
    const id = await add(alice, "a", "Recruiter");
    const bob = await signedIn(app, "bob@test.example");
    const bobId = (await bob.get("/api/auth/me")).body.id;
    await saveEmbeddings(pool, bobId, [{ id, hash: "x", embedding: [1, 1] }]);
    expect((await pool.query("SELECT * FROM contact_embeddings")).rows).toEqual([]);
  });

  it("survives simultaneous selection saves", async () => {
    const a = await add(alice, "a", "Recruiter");
    const results = await Promise.all(Array.from({ length: 5 }, () => select(alice, [a])));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
  });

  it("keeps finished batches when a later one fails", async () => {
    const userId = (await alice.get("/api/auth/me")).body.id;
    const many = Array.from({ length: 70 }, (_, i) => ({ name: `n${i}`, email: `n${i}@x.example`, role: `Engineer ${i}`, company: "" }));
    await insertContacts(pool, userId, many);
    let calls = 0;
    embed.mockImplementation(async (texts) => {
      if (++calls === 3) throw new AiError("The embedding model took too long.", 504);
      return texts.map(vector);
    });
    const { body } = await run(alice).expect(200);
    expect(body.warnings.join()).toMatch(/Some contacts.*too long/);
    expect(body.stats).toEqual({ embedded: 64, cached: 0 });
    expect((await run(alice)).body.stats).toEqual({ embedded: 6, cached: 64 });
  });

  it("ranks at most 2000 contacts and says so", async () => {
    const userId = (await alice.get("/api/auth/me")).body.id;
    const many = Array.from({ length: 2001 }, (_, i) => ({ name: `n${i}`, email: `n${i}@x.example`, role: "Recruiter", company: "" }));
    await insertContacts(pool, userId, many);
    const { body } = await run(alice).expect(200);
    expect(body.results).toHaveLength(2000);
    expect(body.truncated).toBe(true);
  });

  it("cancels the model call when the user disconnects", async () => {
    await add(alice, "a", "Recruiter");
    let signal: AbortSignal | undefined;
    embed.mockImplementationOnce((_texts, s) => {
      signal = s;
      return new Promise((_resolve, reject) => s!.addEventListener("abort", () => reject(new AiError("stopped", 503))));
    });
    const pending = run(alice);
    pending.end(() => {});
    await vi.waitFor(() => expect(signal).toBeDefined(), { timeout: 5000 });
    pending.abort();
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
  });

  it("limits each account to 30 rankings in 10 minutes", async () => {
    for (let i = 0; i < 30; i += 1) await run(alice).expect(200);
    await run(alice).expect(429);
    await run(await signedIn(app, "bob@test.example")).expect(200);
  });
});
