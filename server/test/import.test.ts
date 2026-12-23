import { readFile } from "node:fs/promises";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { CsvError, parseContactsCsv } from "../src/import/parse.js";
import { insertContacts } from "../src/import/repository.js";
import { createTestPool, csrf, signedIn } from "./helpers.js";

const pool = createTestPool();
let app: ReturnType<typeof createApp>;
let alice: Awaited<ReturnType<typeof signedIn>>;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  app = createApp(pool);
  alice = await signedIn(app, "alice@test.example");
});
afterAll(() => pool.end());

const csv = (...lines: string[]) => ["name,email,company,role", ...lines].join("\r\n");
const ada = "Ada,ada@acme.example,Acme,Recruiter";
const bo = "Bo,bo@acme.example,Acme,Engineer";
const upload = (agent: typeof alice, body: string | Buffer, path = "") =>
  agent.post(`/api/contacts/import${path}`).set("Content-Type", "text/csv").send(body);
const saved = async (agent: typeof alice) => (await agent.get("/api/contacts").expect(200)).body;
const statuses = (body: { rows: { status: string }[] }) => body.rows.map((row) => row.status);

describe("reading a CSV", () => {
  const parse = (text: string) => parseContactsCsv(Buffer.from(text));

  it("handles a BOM, quoted commas, any column order and case, and blank lines", () => {
    const { rows, ignoredColumns } = parse('\uFEFFEmail,Notes,NAME\n\n"ADA@acme.example",x,"Lovelace, Ada"\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ row: 3, name: "Lovelace, Ada", email: "ada@acme.example", status: "valid" });
    expect(ignoredColumns).toEqual(["notes"]);
  });

  it.each([
    ["an empty file", ""],
    ["a header only", "name,email\n"],
    ["a missing column", "name,company\nAda,Acme"],
    ["semicolons", "name;email\nAda;ada@acme.example"],
    ["a repeated column", "name,email,email\nAda,a@acme.example,b@acme.example"],
    ["an unclosed quote", 'name,email\n"Ada,ada@acme.example'],
    ["binary content", "name,email\n\0\0"],
    ["an oversized row", `name,email\n${"x".repeat(10_001)},a@acme.example`],
    ["too many blank lines", `name,email\n${"\n".repeat(2000)}Ada,ada@acme.example`],
    ["too many rows", csv(...Array.from({ length: 501 }, (_, i) => `P,p${i}@acme.example,,`))],
  ])("rejects %s", (_label, text) => {
    expect(() => parse(text)).toThrow(CsvError);
  });

  it("splits mixed line endings", () => {
    const { rows } = parse("name,email\r\nAda,ada@acme.example\nBo,bo@acme.example\rCy,cy@acme.example");
    expect(rows.map((row) => row.status)).toEqual(["valid", "valid", "valid"]);
  });

  it("rejects text that is not UTF-8", () => {
    expect(() => parseContactsCsv(Buffer.from("name,email\nZo\xeb,z@acme.example", "latin1"))).toThrow(/UTF-8/);
  });

  it("accepts exactly 500 rows", () => {
    expect(parse(csv(...Array.from({ length: 500 }, (_, i) => `P,p${i}@acme.example,,`))).rows).toHaveLength(500);
  });
});

describe("import API", () => {
  it("previews without saving anything", async () => {
    const res = await upload(alice, csv(ada, bo), "/preview").expect(200);
    expect(statuses(res.body)).toEqual(["ready", "ready"]);
    expect(await saved(alice)).toEqual([]);
  });

  it("imports the valid rows", async () => {
    const res = await upload(alice, csv(ada, bo)).expect(200);
    expect(res.body).toEqual({ imported: 2, skipped: 0 });
    expect(await saved(alice)).toHaveLength(2);
  });

  it("explains invalid rows and duplicates, and imports only the rest", async () => {
    await alice.post("/api/contacts").send({ name: "Bo", email: "bo@acme.example" }).expect(201);
    const file = csv(ada, "Ada Two,ADA@acme.example,,", bo, ",nobody,,", "Cy,cy@acme.example,Acme, Inc.,x");

    const { body } = await upload(alice, file, "/preview").expect(200);
    expect(statuses(body)).toEqual(["ready", "duplicate_in_file", "already_exists", "invalid", "invalid"]);
    expect(body.rows[1].errors).toEqual(["Same email as row 2"]);
    expect(body.rows[3].errors).toEqual(["name: Name is required", "email: Enter a valid email address"]);
    expect((await upload(alice, file).expect(200)).body).toEqual({ imported: 1, skipped: 4 });
    expect(await saved(alice)).toHaveLength(2);
  });

  it("does not duplicate rows when the same file is imported twice at once", async () => {
    const results = await Promise.all([upload(alice, csv(ada, bo)), upload(alice, csv(bo, ada))]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results[0]!.body.imported + results[1]!.body.imported).toBe(2);
    expect(await saved(alice)).toHaveLength(2);
  });

  it("inserts in email order, so overlapping imports cannot deadlock", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const contact = (email: string) => ({ name: "P", email, company: "", role: "" });
    await insertContacts({ query } as never, 1, [contact("b@acme.example"), contact("a@acme.example")]);
    expect(query.mock.calls[0]![1][2]).toEqual(["a@acme.example", "b@acme.example"]);
  });

  it("saves nothing if the database rejects any row", async () => {
    await pool.query("ALTER TABLE contacts ADD CONSTRAINT test_reject CHECK (name <> 'Bo')");
    try {
      await upload(alice, csv(ada, bo)).expect(500);
      expect(await saved(alice)).toEqual([]);
    } finally {
      await pool.query("ALTER TABLE contacts DROP CONSTRAINT test_reject");
    }
  });

  it("answers bad uploads with a clear 4xx", async () => {
    const bad = await upload(alice, "nonsense", "/preview").expect(400);
    expect(bad.body.error).toMatch(/Missing column/);
    await alice.post("/api/contacts/import").send({ rows: [] }).expect(415);
    await upload(alice, "x".repeat(201 * 1024)).expect(413);
  });

  it("limits each account to 30 import requests in 10 minutes", async () => {
    for (let i = 0; i < 30; i += 1) await upload(alice, csv(ada), "/preview").expect(200);
    await upload(alice, csv(ada), "/preview").expect(429);
    const bob = await signedIn(app, "bob@test.example");
    await upload(bob, csv(ada), "/preview").expect(200);
  });
});

describe("import security", () => {
  it.each(["", "/preview"])("requires a login and the CSRF header on import%s", async (path) => {
    await upload(request.agent(app).set(csrf), csv(ada), path).expect(401);
    await upload(alice, csv(ada), path).set("X-OutreachAI-CSRF", "0").expect(403);
  });

  it("keeps imports and duplicate checks inside one account", async () => {
    await upload(alice, csv(ada)).expect(200);
    const bob = await signedIn(app, "bob@test.example");

    const { body } = await upload(bob, csv(ada), "/preview").expect(200);
    expect(statuses(body)).toEqual(["ready"]); // Bob learns nothing about Alice's contacts
    await upload(bob, csv(ada, bo)).expect(200);
    expect(await saved(alice)).toHaveLength(1);
    expect(await saved(bob)).toHaveLength(2);
  });

  it("refuses a stale tab showing another account", async () => {
    await upload(alice, csv(ada)).set("X-OutreachAI-User", "999").expect(412);
    expect(await saved(alice)).toEqual([]);
  });

  it("ships a downloadable sample that imports cleanly", async () => {
    const sample = await readFile(new URL("../../client/public/sample-contacts.csv", import.meta.url));
    expect(parseContactsCsv(sample).rows.every((row) => row.status === "valid")).toBe(true);
  });
});
