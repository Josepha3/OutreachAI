import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";

// Tests wipe the table, so they use their own database, never the dev one.
const pool = createPool(process.env.TEST_DATABASE_URL);
const app = createApp(pool);
const ada = { name: "Ada Example", email: "ada@acme.example", company: "Acme", role: "Recruiter" };

beforeAll(() => migrate(pool));
beforeEach(() => pool.query("TRUNCATE contacts RESTART IDENTITY"));
afterAll(() => pool.end());

describe("contacts API", () => {
  it("creates and lists a contact", async () => {
    await request(app).post("/api/contacts").send(ada).expect(201);
    const res = await request(app).get("/api/contacts").expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject(ada);
  });

  it("rejects a duplicate that differs only by case and spaces", async () => {
    await request(app).post("/api/contacts").send(ada).expect(201);
    await request(app).post("/api/contacts").send({ ...ada, email: "  ADA@Acme.example " }).expect(409);
  });

  it("stores only one row when duplicates arrive at the same moment", async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post("/api/contacts").send(ada)),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  });

  it("validates input", async () => {
    const res = await request(app).post("/api/contacts").send({ name: "No Email", email: "nope" }).expect(400);
    expect(res.body.error).toBe("Enter a valid email address");
  });

  it("answers malformed JSON with 400, not 500", async () => {
    await request(app).post("/api/contacts").set("Content-Type", "application/json").send("{bad").expect(400);
  });

  it("treats SQL in a field as plain text", async () => {
    const name = "x'); DROP TABLE contacts; --";
    const res = await request(app).post("/api/contacts").send({ ...ada, name }).expect(201);
    expect(res.body.name).toBe(name);
    await request(app).get("/api/contacts").expect(200);
  });

  it("deletes a contact once", async () => {
    const { body } = await request(app).post("/api/contacts").send(ada);
    await request(app).delete(`/api/contacts/${body.id}`).expect(204);
    await request(app).delete(`/api/contacts/${body.id}`).expect(404);
    await request(app).delete("/api/contacts/abc").expect(404);
  });
});
