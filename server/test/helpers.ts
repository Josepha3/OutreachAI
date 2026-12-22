import type { Express } from "express";
import request from "supertest";
import { createPool } from "../src/db/pool.js";

// Tests destroy data, so refuse anything that is not clearly a test database.
export function createTestPool() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must name a database ending in _test");
  }
  return createPool(url);
}

export const password = "correct horse battery staple";
export const csrf = { "X-OutreachAI-CSRF": "1" };

/** A browser stand-in that keeps cookies and sends the CSRF header. */
export function client(app: Express) {
  return request.agent(app).set(csrf);
}

export async function signedIn(app: Express, email: string) {
  const agent = client(app);
  await agent.post("/api/auth/register").send({ email, password }).expect(201);
  return agent;
}
