import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { createTestPool, csrf, password, signedIn } from "./helpers.js";

const pool = createTestPool();
const ada = { name: "Ada Example", email: "ada@acme.example", company: "Acme", role: "Recruiter" };
let app: ReturnType<typeof createApp>;
let alice: Awaited<ReturnType<typeof signedIn>>;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  app = createApp(pool); // a new app also resets the rate limits
  alice = await signedIn(app, "alice@test.example");
});
afterAll(() => pool.end());

describe("contacts API", () => {
  it("creates and lists a contact", async () => {
    await alice.post("/api/contacts").send(ada).expect(201);
    const res = await alice.get("/api/contacts").expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject(ada);
  });

  it("rejects a duplicate that differs only by case and spaces", async () => {
    await alice.post("/api/contacts").send(ada).expect(201);
    await alice.post("/api/contacts").send({ ...ada, email: "  ADA@Acme.example " }).expect(409);
  });

  it("stores only one row when duplicates arrive at the same moment", async () => {
    const responses = await Promise.all(Array.from({ length: 5 }, () => alice.post("/api/contacts").send(ada)));
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  });

  it("validates input", async () => {
    const res = await alice.post("/api/contacts").send({ name: "No Email", email: "nope" }).expect(400);
    expect(res.body.error).toBe("Enter a valid email address");
  });

  it("answers malformed JSON with 400, not 500", async () => {
    await alice.post("/api/contacts").set("Content-Type", "application/json").send("{bad").expect(400);
  });

  it("treats SQL in a field as plain text", async () => {
    const name = "x'); DROP TABLE contacts; --";
    const res = await alice.post("/api/contacts").send({ ...ada, name }).expect(201);
    expect(res.body.name).toBe(name);
    await alice.get("/api/contacts").expect(200);
  });

  it("deletes a contact once", async () => {
    const { body } = await alice.post("/api/contacts").send(ada);
    await alice.delete(`/api/contacts/${body.id}`).expect(204);
    await alice.delete(`/api/contacts/${body.id}`).expect(404);
    await alice.delete("/api/contacts/abc").expect(404);
  });
});

describe("isolation between users", () => {
  it("requires a login for every contact route", async () => {
    await request(app).get("/api/contacts").expect(401);
    await request(app).post("/api/contacts").set(csrf).send(ada).expect(401);
    await request(app).delete("/api/contacts/1").set(csrf).expect(401);
  });

  it("blocks logged-in writes without the CSRF header", async () => {
    const res = await request(app).post("/api/auth/login").set(csrf).send({ email: "alice@test.example", password });
    const cookie = res.headers["set-cookie"]![0]!;
    await request(app).post("/api/contacts").set("Cookie", cookie).send(ada).expect(403);
    await request(app).delete("/api/contacts/1").set("Cookie", cookie).expect(403);
  });

  it("refuses a tab that is still showing another account", async () => {
    await alice.post("/api/contacts").set("X-OutreachAI-User", "999").send(ada).expect(412);
    expect((await alice.get("/api/contacts")).body).toEqual([]);
  });

  it("rejects NUL characters with 400", async () => {
    await alice.post("/api/contacts").send({ ...ada, company: "a\u0000b" }).expect(400);
  });

  it("hides one user's contacts from another and blocks deleting them", async () => {
    const { body } = await alice.post("/api/contacts").send(ada).expect(201);
    const bob = await signedIn(app, "bob@test.example");

    expect((await bob.get("/api/contacts").expect(200)).body).toEqual([]);
    await bob.delete(`/api/contacts/${body.id}`).expect(404);
    expect((await alice.get("/api/contacts")).body).toHaveLength(1);
  });

  it("lets two users save the same person", async () => {
    await alice.post("/api/contacts").send(ada).expect(201);
    const bob = await signedIn(app, "bob@test.example");
    await bob.post("/api/contacts").send(ada).expect(201);
  });

  it("ignores a user id supplied by the client", async () => {
    const bob = await signedIn(app, "bob@test.example");
    await bob.post("/api/contacts").send({ ...ada, userId: 1, user_id: 1 }).expect(201);
    expect((await alice.get("/api/contacts")).body).toEqual([]);
  });
});
