import { createPool } from "./pool.js";
import { migrate } from "./migrate.js";

const pool = createPool(process.env.DATABASE_URL);
const applied = await migrate(pool);
await pool.end();
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is already up to date.");
