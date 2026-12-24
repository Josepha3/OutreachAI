import type { Profile } from "../resume/schema.js";
import { appearsIn } from "../resume/extract.js";

/** Pure scoring: no database, no model. Names and email addresses are never scored. */

export const weights = { role: 40, similarity: 30, skills: 15, company: 15 };
// Unknown sits between a match and a mismatch: missing data is not held against a contact.
const NEUTRAL = 0.5;

export type Family = "recruiting" | "engineering" | "data" | "product" | "design" | "research" | "other";
export type Status = "match" | "partial" | "mismatch" | "unknown";
export type Factor = { factor: keyof typeof weights; status: Status; value: number | null; reason: string };

const patterns: [Family, RegExp][] = [
  ["recruiting", /\b(recruiters?|recruiting|recruitment|talent|sourcers?|human resources|hr|people operations)\b/i],
  ["other", /\b(sales|marketing|finance|financial|accountants?|accounting|legal|counsel|customer success|business develop\w*|real estate|civil|mechanical|chemical|electrical)\b/i],
  ["data", /\b(data|machine learning|ml|ai|analytics)\b/i],
  ["product", /\b(product (managers?|management|owners?|leads?|leaders?)|(head|director|vp) of product)\b/i],
  ["design", /\b(designers?|ux|ui design)\b/i],
  ["research", /\b(research\w*|professors?|scientists?)\b/i],
  ["engineering", /\b(engineers?|engineering|developers?|swe|sde|programmers?|devops|sre|software|cto|qa)\b/i],
];
const labels: Record<Family, string> = {
  recruiting: "recruiting",
  engineering: "engineering",
  data: "data",
  product: "product",
  design: "design",
  research: "research",
  other: "business",
};

const matching = (text: string) => patterns.filter(([, pattern]) => pattern.test(text)).map(([family]) => family);
// Fields that change what "engineer" or "developer" means. Other words only name a team.
const notSoftware = /\b(sales|business|real estate|civil|mechanical|chemical|electrical)\b/i;

export function familiesOf(title: string): Family[] {
  // "Software Engineer, Recruiting Platform": what follows the separator is the team.
  const [head = "", ...rest] = title.split(/\s*(?:[,|(@]|\s[-–—]\s|\bat\b)\s*/);
  let found = matching(head);
  if (found.length === 0) found = matching(rest.join(" "));
  // "HR Software Engineer" builds software; "Engineering Recruiter" recruits.
  if (/\b(engineer|developer|programmer|swe|sde)( (i{1,3}|iv|[1-5]))?$/i.test(head.trim()) && !notSoftware.test(head)) {
    return found.includes("data") ? ["data", "engineering"] : ["engineering"];
  }
  if (found.includes("recruiting")) return ["recruiting"];
  if (found.includes("other")) return ["other"];
  return found;
}

export type Intent = { wanted: Family[]; jobSearch: boolean };

export function readGoal(goal: string): Intent {
  const jobSearch = /\b(intern\w*|jobs?|hiring|hire|role|position|career|referrals?|new grad|employment)\b/i.test(goal);
  // Unlike a job title, a goal may name several kinds of people.
  // Drop what the user is leaving or ruling out: "from marketing into", "not recruiters".
  const positive = goal
    .replace(/\bfrom\s+[\w\s/-]{1,40}?\s+(?=(in)?to\b)/gi, "")
    .replace(/\b(not|no|without|except|excluding)\s+(a\s+|an\s+|any\s+)?[\w-]+(\s+(background|experience))?/gi, "");
  let wanted = matching(positive);
  if (wanted.length === 0 && jobSearch) wanted = ["recruiting", "engineering"];
  return { wanted, jobSearch };
}

const related: Partial<Record<Family, Partial<Record<Family, number>>>> = {
  engineering: { data: 0.6, research: 0.4, product: 0.4, design: 0.3 },
  data: { engineering: 0.6, research: 0.6 },
  product: { design: 0.6, engineering: 0.4 },
  design: { product: 0.6 },
  research: { data: 0.6, engineering: 0.4 },
};

function roleFactor(role: string, intent: Intent): Factor {
  const make = (status: Status, value: number | null, reason: string): Factor => ({ factor: "role", status, value, reason });
  if (!role) return make("unknown", null, "No role on file");
  if (intent.wanted.length === 0) return make("unknown", null, "Your goal does not name a kind of role");
  const families = familiesOf(role);
  if (families.length === 0) return make("unknown", null, `The title "${role}" was not recognised`);

  const match = families.find((family) => intent.wanted.includes(family));
  if (match) return make("match", 1, `"${role}" is ${match === "engineering" ? "an" : "a"} ${labels[match]} role, which your goal asks for`);
  if (families.includes("recruiting") && intent.jobSearch) {
    return make("partial", 0.7, `"${role}" can help with a job search`);
  }
  const closeness = Math.max(0, ...families.flatMap((f) => intent.wanted.map((w) => related[w]?.[f] ?? 0)));
  if (closeness > 0) return make("partial", closeness, `"${role}" is related to what your goal asks for`);
  return make("mismatch", 0.1, `"${role}" is not a kind of role your goal asks for`);
}

const companyKey = (name: string) =>
  name.replace(/[,.]?\s+(inc|incorporated|llc|ltd|limited|gmbh|corp|corporation|co)\.?$/i, "").trim();
// Company names that are also everyday words in a goal.
const genericNames = /^(software|data|tech|technology|engineering|labs?|summer|intern|internship|product|design|research)$/i;

function companyFactor(company: string, goal: string, profile: Profile | null): Factor {
  const make = (status: Status, value: number | null, reason: string): Factor => ({ factor: "company", status, value, reason });
  if (!company) return make("unknown", null, "No company on file");
  const key = companyKey(company);
  if (key.length > 1 && !genericNames.test(key) && appearsIn(goal, key)) return make("match", 1, `Your goal mentions ${company}`);
  const known = [
    ...(profile?.experience.map((e) => e.organization) ?? []),
    ...(profile?.education.map((e) => e.school) ?? []),
  ];
  if (known.some((name) => name && companyKey(name).toLowerCase() === key.toLowerCase())) {
    return make("match", 0.9, `${company} is also on your resume`);
  }
  return make("unknown", null, `Nothing links ${company} to your goal or resume`);
}

function skillFactor(text: string, profile: Profile | null): Factor {
  const make = (status: Status, value: number | null, reason: string): Factor => ({ factor: "skills", status, value, reason });
  if (!profile) return make("unknown", null, "No saved resume to compare skills");
  const skills = [...profile.programmingLanguages, ...profile.frameworks, ...profile.technicalSkills, ...profile.interests];
  const shared = [...new Set(skills.filter((skill) => {
    // Short names need care: the language "Go" is not the "Go" in "Go-To-Market".
    const haystack = skill.length <= 2 ? text.replace(/\S*-\S*/g, " ") : text;
    return skill.length > 1 && appearsIn(haystack, skill);
  }))];
  if (shared.length === 0) return make("unknown", null, "Their title and company mention none of your skills");
  const value = Math.min(1, 0.5 + 0.25 * shared.length);
  return make("match", value, `Mentions ${shared.slice(0, 3).join(", ")} from your resume`);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * (b[i] ?? 0);
    normA += a[i]! ** 2;
    normB += (b[i] ?? 0) ** 2;
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

/**
 * Cosine values from one model sit in a narrow band, so they are spread to 0..1 across this
 * user's contacts. The minimum span stops tiny differences looking decisive.
 */
export function normalise(values: (number | null)[], minSpan = 0.1): (number | null)[] {
  const known = values.filter((v): v is number => v !== null);
  if (known.length === 0) return values;
  const min = known.reduce((a, b) => Math.min(a, b));
  const max = known.reduce((a, b) => Math.max(a, b));
  const span = Math.max(max - min, minSpan);
  const low = (min + max - span) / 2;
  return values.map((v) => (v === null ? null : Math.min(1, Math.max(0, (v - low) / span))));
}

function similarityFactor(value: number | null): Factor {
  const make = (status: Status, reason: string): Factor => ({ factor: "similarity", status, value, reason });
  if (value === null) return make("unknown", "Text similarity not available");
  if (value >= 0.66) return make("match", "Role and company read as closer to your goal than most");
  if (value >= 0.33) return make("partial", "Role and company read as moderately close to your goal");
  return make("mismatch", "Role and company read as further from your goal than most");
}

export type Scorable = { id: number; name: string; email: string; company: string; role: string };
export type Ranked = Scorable & { score: number | null; families: Family[]; factors: Factor[] };

/** `similarities` holds one raw cosine value (or null) per contact. */
export function rank(
  contacts: Scorable[],
  goal: string,
  profile: Profile | null,
  similarities: (number | null)[],
): Ranked[] {
  const intent = readGoal(goal);
  const spread = normalise(similarities);

  const results = contacts.map((contact, index): Ranked => {
    const factors = [
      roleFactor(contact.role, intent),
      similarityFactor(spread[index] ?? null),
      skillFactor(`${contact.role}\n${contact.company}`, profile),
      companyFactor(contact.company, goal, profile),
    ];
    // With neither role nor company there is nothing to judge, so no score is invented.
    const score =
      contact.role || contact.company
        ? Math.round(factors.reduce((sum, f) => sum + weights[f.factor] * (f.value ?? NEUTRAL), 0))
        : null;
    const { id, name, email, company, role } = contact;
    return { id, name, email, company, role, score, families: familiesOf(role), factors };
  });

  return results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name) || a.id - b.id);
}
