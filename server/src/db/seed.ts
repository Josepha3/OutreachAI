import { createPool } from "./pool.js";
import { createContact } from "../contacts/repository.js";

// Fictional people. The reserved .example domain can never receive real mail.
const samples = [
  { name: "Priya Raman", email: "priya.raman@northwind.example", company: "Northwind Labs", role: "University Recruiter" },
  { name: "Marcus Bell", email: "marcus.bell@lumenforge.example", company: "Lumen Forge", role: "Engineering Manager" },
  { name: "Elena Sokolova", email: "elena.s@harborbyte.example", company: "HarborByte", role: "Senior Software Engineer" },
  { name: "Daniel Okafor", email: "daniel.okafor@quillstack.example", company: "Quillstack", role: "Talent Partner" },
  { name: "Mei Tanaka", email: "mei.tanaka@cobaltgrid.example", company: "Cobalt Grid", role: "Data Platform Lead" },
];

const pool = createPool(process.env.DATABASE_URL);
let added = 0;
for (const sample of samples) {
  if (await createContact(pool, sample)) added += 1;
}
await pool.end();
console.log(`Added ${added} sample contacts (${samples.length - added} already existed).`);
