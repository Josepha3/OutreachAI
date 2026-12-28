/**
 * npm run demo:reset   erase the demo database and fill it with fresh fictional data
 * (npm run demo does this automatically the first time)
 */
import pg from "pg";
import { demoDatabaseUrl, demoUser } from "../src/demo/config.js";
import { isSeeded, seedDemo } from "../src/demo/seed.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";

const url = demoDatabaseUrl();
const name = new URL(url).pathname.slice(1);

async function ensureDatabase() {
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!found.rowCount) await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
  } finally {
    await client.end();
  }
}

await ensureDatabase();
const pool = createPool(url);
try {
  if (process.argv.includes("--if-empty") && (await isSeeded(pool))) {
    await migrate(pool); // an update may have added migrations since the data was made
    console.log("Demo data is already there. Reset it with: npm run demo:reset");
  } else {
    await seedDemo(pool);
    console.log(`Demo data ready. Sign in as ${demoUser.email} / ${demoUser.password}`);
  }
} finally {
  await pool.end();
}
