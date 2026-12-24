/**
 * npm run rank:bench            real embedding model: speed and quality
 * npm run rank:bench -- --fake  no model: measures only database and scoring overhead
 * Uses the test database, never your real one.
 */
import { randomUUID } from "node:crypto";
import { createOllamaEmbedder, type Embedder } from "../src/ai/embed.js";
import { createUser } from "../src/auth/repository.js";
import { insertContacts } from "../src/import/repository.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { rankForUser } from "../src/ranking/service.js";
import { fixtures, goal, quality } from "./ranking-fixtures.js";

const fake = process.argv.includes("--fake");
const stub: Embedder = {
  model: "fake",
  embed: async (texts) => texts.map((t) => Array.from({ length: 768 }, (_, i) => Math.sin(t.length * (i + 1)) + 0.01)),
};
const embedder = fake ? stub : createOllamaEmbedder();
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test");
const pool = createPool(url);
const roles = ["Software Engineer", "Recruiter", "Engineering Manager", "Data Analyst", "Sales Lead", "Designer", "Product Manager", ""];

async function withContacts<T>(contacts: Parameters<typeof insertContacts>[2], work: (userId: number) => Promise<T>) {
  const user = (await createUser(pool, `bench-${randomUUID()}@bench.example`, "no-login"))!;
  try {
    await insertContacts(pool, user.id, contacts);
    return await work(user.id);
  } finally {
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
  }
}

async function timed(userId: number) {
  const start = performance.now();
  const result = await rankForUser(pool, userId, goal, embedder);
  if (!result.semantic) throw new Error(result.warnings.join(" "));
  return { ms: performance.now() - start, ...result };
}

try {
  await migrate(pool);
  console.log(`Embedding model: ${embedder.model}${fake ? " (no real model: speed figures exclude AI time)" : ""}`);
  if (!fake) await embedder.embed(["warm up"]); // model loading is not part of the timings

  console.log("\nContacts | unique texts | first run (ms) | cached run (ms)");
  for (const size of [10, 100, 500, 2000]) {
    const contacts = Array.from({ length: size }, (_, i) => ({
      name: `Person ${i}`,
      email: `p${i}@bench.example`,
      role: roles[i % roles.length]!,
      company: `Company ${i % Math.ceil(size / 2)}`,
    }));
    await withContacts(contacts, async (userId) => {
      const cold = await timed(userId);
      const runs = [await timed(userId), await timed(userId), await timed(userId)].map((r) => r.ms).sort((a, b) => a - b);
      console.log(`${String(size).padStart(8)} | ${String(cold.stats.embedded).padStart(12)} | ${cold.ms.toFixed(0).padStart(14)} | ${runs[1]!.toFixed(0).padStart(15)}`);
    });
  }

  if (!fake) {
    await withContacts(fixtures, async (userId) => {
      const hybrid = await timed(userId);
      const rules = await rankForUser(pool, userId, goal, {
        model: embedder.model,
        embed: async () => {
          const { AiError } = await import("../src/ai/ollama.js");
          throw new AiError("disabled for comparison", 503);
        },
      });
      console.log(`\nQuality on ${fixtures.length} fictional contacts (top 8):`);
      for (const [label, run] of [["rules only", rules], ["hybrid", hybrid]] as const) {
        const q = quality(run.results);
        console.log(`  ${label.padEnd(10)} precision ${q.precision.toFixed(2)}  nDCG ${q.ndcg.toFixed(3)}`);
      }
      hybrid.results.forEach((r, i) => console.log(`  ${String(i + 1).padStart(2)}. ${r.score} ${r.role} @ ${r.company}`));
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
