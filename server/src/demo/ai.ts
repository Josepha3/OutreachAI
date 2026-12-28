import type { Embedder } from "../ai/embed.js";
import type { Chat } from "../ai/ollama.js";

/**
 * Stand-ins for the local model, so the demo runs without Ollama. They fill templates:
 * this is sample text, not AI, and the app says so. Set DEMO_AI=ollama for the real model.
 */

const known = {
  programmingLanguages: ["Python", "TypeScript", "JavaScript", "Java", "SQL", "C++", "Go", "Rust"],
  frameworks: ["React", "Express", "Flask", "Django", "Spring Boot", "Vue", "Angular"],
  technicalSkills: ["Docker", "Git", "PostgreSQL", "Linux", "AWS", "Kubernetes", "MongoDB"],
};

const between = (text: string) => {
  const lines = text.split("\n");
  return lines.slice(1, -1).join("\n");
};

type Facts = {
  sender: { education: { school: string; field: string }[]; projects: { name: string; technologies: string[] }[]; skills: string[] };
  recipient: { company: string };
  previousEmail?: string;
};

function email(system: string, facts: Facts) {
  const study = facts.sender.education[0];
  const project = facts.sender.projects[0];
  const tools = project?.technologies.slice(0, 2).join(" and ") || facts.sender.skills.slice(0, 2).join(" and ");
  const built = project
    ? `I built ${project.name}${tools ? ` with ${tools}` : ""}.`
    : `I have been practising ${tools || "software development"}.`;
  const at = facts.recipient.company ? ` at ${facts.recipient.company}` : "";
  const ask = system.includes("15 minute")
    ? `Would you have 15 minutes to talk about your work${at}?`
    : system.includes("referring")
      ? `Would you be open to referring me for a role${at}? I understand if that is not possible.`
      : `Are there internship openings${at}, or do you have advice on applying?`;
  if (facts.previousEmail !== undefined) {
    return {
      subject: "Following up",
      body: `I am following up on my earlier note, in case it was buried. ${built} I would still value a short answer, whenever you have a moment. ${ask}`,
    };
  }
  const intro = study ? `I am studying ${study.field || "software"} at ${study.school}.` : "I am a student interested in software.";
  return { subject: "A question from a student developer", body: `${intro} ${built} I am looking for my next opportunity to learn by building real software. ${ask}` };
}

export const sampleChat: Chat = async ({ system, user }) => {
  if (system.startsWith("You extract facts")) {
    const resume = between(user).toLowerCase();
    const found = (names: string[]) =>
      names.filter((n) => new RegExp(`(?<![a-z+])${n.toLowerCase().replace(/[+]/g, "\\+")}(?![a-z+])`).test(resume));
    return JSON.stringify({
      technicalSkills: found(known.technicalSkills),
      programmingLanguages: found(known.programmingLanguages),
      frameworks: found(known.frameworks),
      interests: [],
      education: [],
      experience: [],
      projects: [],
    });
  }
  return JSON.stringify(email(system, JSON.parse(between(user)) as Facts));
};

/** Bag of words: texts that share words are "similar". */
export const sampleEmbedder: Embedder = {
  model: "demo-words",
  embed: async (texts) =>
    texts.map((text) => {
      const vector = new Array<number>(128).fill(0);
      vector[0] = 0.01;
      for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
        let hash = 0;
        for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 127;
        vector[hash + 1]! += 1;
      }
      return vector;
    }),
};
