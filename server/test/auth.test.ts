import request from "supertest";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { migrate } from "../src/db/migrate.js";
import { client, createTestPool, password, signedIn } from "./helpers.js";

const pool = createTestPool();
const email = "alice@test.example";
let app: ReturnType<typeof createApp>;

beforeAll(() => migrate(pool));
beforeEach(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  app = createApp(pool);
});
afterAll(() => pool.end());

describe("passwords", () => {
  it("salts every hash and verifies only the right password", async () => {
    const [first, second] = await Promise.all([hashPassword(password), hashPassword(password)]);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword(password + "!", first)).toBe(false);
  });
});

describe("accounts", () => {
  it("registers, never returning or storing the plain password", async () => {
    const res = await client(app).post("/api/auth/register").send({ email, password }).expect(201);
    expect(Object.keys(res.body).sort()).toEqual(["email", "id"]);
    const { rows } = await pool.query("SELECT password_hash FROM users");
    expect(rows[0].password_hash).not.toContain(password);
  });

  it("rejects short passwords and duplicate emails", async () => {
    await client(app).post("/api/auth/register").send({ email, password: "too short" }).expect(400);
    await signedIn(app, email);
    await client(app).post("/api/auth/register").send({ email: "ALICE@test.example", password }).expect(409);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    await signedIn(app, email);
    const wrong = await client(app).post("/api/auth/login").send({ email, password: "x" }).expect(401);
    const unknown = await client(app)
      .post("/api/auth/login")
      .send({ email: "nobody@test.example", password })
      .expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it("blocks further logins after 10 failures, even with the right password", async () => {
    await signedIn(app, email);
    for (let i = 0; i < 10; i += 1) {
      await client(app).post("/api/auth/login").send({ email, password: "wrong" }).expect(401);
    }
    await client(app).post("/api/auth/login").send({ email, password }).expect(429);
  });
});

describe("registration limit", () => {
  it("refuses the 11th attempt in an hour", async () => {
    for (let i = 0; i < 10; i += 1) {
      await client(app).post("/api/auth/register").send({}).expect(400);
    }
    await client(app).post("/api/auth/register").send({ email, password }).expect(429);
  });
});

describe("sessions", () => {
  it("sets a protected cookie and stores only its hash", async () => {
    const res = await client(app).post("/api/auth/register").send({ email, password });
    const cookie = res.headers["set-cookie"]![0]!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const token = cookie.split(";")[0]!.split("=")[1]!;
    const { rows } = await pool.query("SELECT token_hash FROM sessions");
    expect(rows[0].token_hash).toEqual(createHash("sha256").update(token).digest());
  });

  it("stops accepting a cookie after logout, even if it was copied", async () => {
    const res = await client(app).post("/api/auth/register").send({ email, password });
    const cookie = res.headers["set-cookie"]![0]!.split(";")[0]!;
    await request(app).get("/api/auth/me").set("Cookie", cookie).expect(200);
    await client(app).post("/api/auth/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/api/auth/me").set("Cookie", cookie).expect(401);
  });

  it("rejects expired and made-up sessions", async () => {
    const alice = await signedIn(app, email);
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    await alice.get("/api/auth/me").expect(401);
    await request(app).get("/api/auth/me").set("Cookie", "outreach_session=made-up").expect(401);
  });

  it("replaces the old session when logging in again", async () => {
    const alice = await signedIn(app, email);
    await alice.post("/api/auth/login").send({ email, password }).expect(200);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM sessions");
    expect(rows[0].n).toBe(1);
  });

  it("blocks state-changing requests without the CSRF header", async () => {
    await request(app).post("/api/auth/register").send({ email, password }).expect(403);
    await request(app).post("/api/auth/logout").expect(403);
  });
});
