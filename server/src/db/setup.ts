import { createPool } from "./pool.js";
import { migrate } from "./migrate.js";

const pool = createPool(process.env.DATABASE_URL);
await migrate(pool);
await pool.end();
console.log("Database schema is ready.");
