import { hashPassword } from "../auth/password.js";
import { createUser, findUserByEmail } from "../auth/repository.js";
import { passwordSchema } from "../auth/schema.js";
import { createContact } from "../contacts/repository.js";
import { createPool } from "./pool.js";

const demoEmail = "demo@outreachai.example";

// Fictional people. The reserved .example domain can never receive real mail.
const samples = [
  { name: "Priya Raman", email: "priya.raman@northwind.example", company: "Northwind Labs", role: "University Recruiter" },
  { name: "Marcus Bell", email: "marcus.bell@lumenforge.example", company: "Lumen Forge", role: "Engineering Manager" },
  { name: "Elena Sokolova", email: "elena.s@harborbyte.example", company: "HarborByte", role: "Senior Software Engineer" },
  { name: "Daniel Okafor", email: "daniel.okafor@quillstack.example", company: "Quillstack", role: "Talent Partner" },
  { name: "Mei Tanaka", email: "mei.tanaka@cobaltgrid.example", company: "Cobalt Grid", role: "Data Platform Lead" },
];

const password = passwordSchema.safeParse(process.env.DEMO_PASSWORD);
if (process.env.NODE_ENV === "production" || !password.success) {
  console.error("Set DEMO_PASSWORD (15+ characters) in .env. Seeding is disabled in production.");
  process.exit(1);
}

const pool = createPool(process.env.DATABASE_URL);
const user =
  (await findUserByEmail(pool, demoEmail)) ??
  (await createUser(pool, demoEmail, await hashPassword(password.data)));
if (!user) throw new Error("Could not create the demo account");

let added = 0;
for (const sample of samples) {
  if (await createContact(pool, user.id, sample)) added += 1;
}
await pool.end();
console.log(`Demo account ${demoEmail}: added ${added} sample contacts.`);
