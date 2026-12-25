/**
 * npm run draft:bench              6 fictional emails with your real model
 * npm run draft:bench -- --count 12
 * Calls the model only: no database, nothing saved or sent.
 */
import { createOllamaChat, ollamaConfig } from "../src/ai/ollama.js";
import { assembleBody, purposes, writeEmail } from "../src/drafts/generate.js";
import type { Profile } from "../src/resume/schema.js";

const profile: Profile = {
  version: 1,
  programmingLanguages: ["Python", "TypeScript", "Java", "SQL"],
  frameworks: ["React", "Express", "Flask"],
  technicalSkills: ["Docker", "Git", "PostgreSQL"],
  interests: ["backend engineering", "developer tools"],
  education: [{ school: "Lakeside State University", degree: "B.S.", field: "Computer Science", dates: "2023 - 2027" }],
  experience: [
    { title: "Software Engineering Intern", organization: "Brightpeak", dates: "2026", highlights: ["Built a REST API in Express."] },
  ],
  projects: [{ name: "StudyBuddy", description: "A study-group scheduler.", technologies: ["React", "Flask"] }],
};
const goal = "Find software engineers and recruiters who could help me secure a Summer 2027 software engineering internship.";
const recipients = [
  { name: "Priya Raman", role: "University Recruiter", company: "Northwind Labs" },
  { name: "Marcus Bell", role: "Engineering Manager", company: "Lumen Forge" },
  { name: "Elena Sokolova", role: "Senior Software Engineer", company: "HarborByte" },
  { name: "Daniel Okafor", role: "Talent Partner", company: "Quillstack" },
  { name: "Mei Tanaka", role: "Data Platform Lead", company: "Cobalt Grid" },
  { name: "Kit Vale", role: "Member of Technical Staff", company: "Fernlabs" },
];

const asked = Number(process.argv[process.argv.indexOf("--count") + 1]);
const count = process.argv.includes("--count") && asked >= 1 ? Math.min(Math.floor(asked), 50) : 6;
const chat = createOllamaChat(ollamaConfig());
const times: number[] = [];
let retried = 0;
let failed = 0;
let sample = "";

console.log(`Model: ${process.env.OLLAMA_MODEL || "qwen2.5:7b"}. Generating ${count} emails one after another.`);
console.log("Run `ollama stop <model>` first if the first timing should include loading it.\n");
const started = performance.now();
for (let i = 0; i < count; i += 1) {
  const recipient = recipients[i % recipients.length]!;
  const purpose = purposes[i % purposes.length]!;
  const start = performance.now();
  try {
    const email = await writeEmail(chat, { purpose, goal, profile, recipient });
    if (email.attempts > 1) retried += 1;
    sample ||= `Subject: ${email.subject}\n\n${assembleBody(email.body, recipient.name, "Jordan Avery")}`;
    console.log(`${i + 1}. ${purpose.padEnd(11)} ok   ${((performance.now() - start) / 1000).toFixed(1)} s, attempts: ${email.attempts}`);
    times.push((performance.now() - start) / 1000);
  } catch (error) {
    failed += 1;
    console.log(`${i + 1}. ${purpose.padEnd(11)} FAIL ${error instanceof Error ? error.message : error}`);
  }
}

if (times.length) {
  const later = times.slice(1).sort((a, b) => a - b);
  console.log(`\nFirst successful email: ${times[0]!.toFixed(1)} s`);
  if (later.length) console.log(`Median of the rest: ${later[Math.floor((later.length - 1) / 2)]!.toFixed(1)} s, slowest: ${later.at(-1)!.toFixed(1)} s`);
  console.log(`Batch total: ${((performance.now() - started) / 1000).toFixed(1)} s`);
  console.log(`Passed checks: ${times.length}/${count} (${retried} needed a second attempt, ${failed} failed)`);
  console.log(`\nRead this sample yourself; the checks cannot judge quality or catch every false claim:\n\n${sample}`);
} else {
  process.exitCode = 1;
}
