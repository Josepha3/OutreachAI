import { findUserByEmail } from "../auth/repository.js";
import { claimContacts } from "./claim-contacts.js";
import { createPool } from "./pool.js";

const email = process.argv[2]?.trim().toLowerCase();
const pool = createPool(process.env.DATABASE_URL);
const user = email ? await findUserByEmail(pool, email) : null;

if (user) {
  console.log(`Moved ${await claimContacts(pool, user.id)} contacts to ${user.email}.`);
} else {
  console.error("Register in the app first, then run: npm run db:claim -- you@example.com");
  process.exitCode = 1;
}
await pool.end();
