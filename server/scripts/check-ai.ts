/** Runs the fictional sample resume through your real model: npm run ai:check */
import { readFile } from "node:fs/promises";
import { createOllamaChat, ollamaConfig } from "../src/ai/ollama.js";
import { analyzeResume } from "../src/resume/extract.js";
import { extractText } from "../src/resume/pdf.js";

const expected = {
  programmingLanguages: ["Python", "TypeScript", "Java", "SQL"],
  frameworks: ["React", "Express", "Flask"],
  technicalSkills: ["Docker", "Git", "PostgreSQL"],
};

const file = await readFile(new URL("../../client/public/sample-resume.pdf", import.meta.url));
const started = Date.now();
try {
  const { profile, removed } = await analyzeResume(createOllamaChat(ollamaConfig()), await extractText(file));
  console.log(JSON.stringify(profile, null, 2));
  const everything = [...profile.programmingLanguages, ...profile.frameworks, ...profile.technicalSkills]
    .join("\n")
    .toLowerCase();
  const wanted = Object.values(expected).flat();
  const missing = wanted.filter((skill) => !everything.includes(skill.toLowerCase()));
  console.log(`\nFound ${wanted.length - missing.length}/${wanted.length} expected skills.`);
  if (missing.length) console.log(`Missing: ${missing.join(", ")}`);
  if (removed.length) console.log(`Removed as not in the resume: ${removed.join(", ")}`);
  console.log(`Education ${profile.education.length}, experience ${profile.experience.length}, projects ${profile.projects.length}.`);
  console.log(`Took ${((Date.now() - started) / 1000).toFixed(1)} s. Run "ollama ps" to see whether the GPU was used.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
