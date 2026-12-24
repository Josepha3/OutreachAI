import { createHash } from "node:crypto";
import type pg from "pg";
import type { Embedder } from "../ai/embed.js";
import { AiError } from "../ai/ollama.js";
import { getResume } from "../resume/repository.js";
import type { Profile } from "../resume/schema.js";
import { contactsWithCache, MAX_RANKED, saveEmbeddings, type CachedContact } from "./repository.js";
import { cosine, rank, readGoal } from "./score.js";

const BATCH = 64;
// For the whole ranking, however many batches it takes. Finished batches stay cached.
const DEADLINE_MS = 150_000;

// nomic-embed-text is trained with these task prefixes. Other models get plain text.
const prefix = (model: string, kind: "query" | "document") =>
  model.startsWith("nomic-embed-text") ? `search_${kind}: ` : "";

const contactText = (model: string, c: { role: string; company: string }) =>
  c.role || c.company
    ? `${prefix(model, "document")}${[c.role && `Job title: ${c.role}`, c.company && `Company: ${c.company}`].filter(Boolean).join(". ")}`
    : null;

function profileText(profile: Profile): string {
  return [
    ...profile.programmingLanguages,
    ...profile.frameworks,
    ...profile.technicalSkills,
    ...profile.interests,
    ...profile.experience.map((e) => e.title),
    ...profile.education.map((e) => e.field),
  ]
    .filter(Boolean)
    .join(", ")
    .slice(0, 1500);
}

async function similarities(
  pool: pg.Pool,
  userId: number,
  embedder: Embedder,
  contacts: CachedContact[],
  goal: string,
  profile: Profile | null,
  signal?: AbortSignal,
) {
  const { model } = embedder;
  const queries = [prefix(model, "query") + goal];
  const background = profile ? profileText(profile) : "";
  if (background) queries.push(`${prefix(model, "query")}Professional background: ${background}`);
  const [goalVector, profileVector] = await embedder.embed(queries, signal);

  const vectors: (number[] | null)[] = contacts.map(() => null);
  const missing = new Map<string, { index: number; hash: string }[]>(); // identical texts are embedded once
  let cached = 0;
  contacts.forEach((contact, index) => {
    const text = contactText(model, contact);
    if (!text) return;
    const hash = createHash("sha256").update(`${model}\n${text}`).digest("hex");
    // A different vector size means the model changed under the same name.
    if (contact.contentHash === hash && contact.embedding?.length === goalVector!.length) {
      vectors[index] = contact.embedding;
      cached += 1;
    } else {
      missing.set(text, [...(missing.get(text) ?? []), { index, hash }]);
    }
  });

  const texts = [...missing.keys()];
  let embedded = 0;
  let failure: string | null = null;
  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    let results: number[][];
    try {
      results = await embedder.embed(batch, signal);
      // Every vector must be comparable with the goal's.
      if (results.some((v) => v.length !== goalVector!.length)) {
        throw new AiError("The embedding model sent an unexpected reply.", 502);
      }
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      failure = error.message; // keep what was already compared
      break;
    }
    const rows = batch.flatMap((text, i) =>
      missing.get(text)!.map(({ index, hash }) => {
        vectors[index] = results[i]!;
        return { id: contacts[index]!.id, hash, embedding: results[i]! };
      }),
    );
    embedded += batch.length;
    // Saved batch by batch, so an interrupted run is not wasted. A cache failure is not fatal.
    await saveEmbeddings(pool, userId, rows).catch((error) => console.error("Embedding cache:", error.message));
  }

  const values = vectors.map((vector) => {
    if (!vector) return null;
    const toGoal = cosine(vector, goalVector!);
    return profileVector ? 0.7 * toGoal + 0.3 * cosine(vector, profileVector) : toGoal;
  });
  return { values, embedded, cached, failure };
}

export async function rankForUser(
  pool: pg.Pool,
  userId: number,
  goal: string,
  embedder: Embedder,
  caller?: AbortSignal,
) {
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
  const [resume, { contacts, total }] = await Promise.all([getResume(pool, userId), contactsWithCache(pool, userId)]);
  const profile = resume?.profile ?? null;
  const warnings: string[] = [];
  if (!profile) warnings.push("No saved resume, so skills and background were not compared.");
  if (total > MAX_RANKED) warnings.push(`Only your newest ${MAX_RANKED} of ${total} contacts were ranked.`);

  let similarity = { values: contacts.map((): number | null => null), embedded: 0, cached: 0, failure: null as string | null };
  let semantic = false;
  if (contacts.length) {
    try {
      similarity = await similarities(pool, userId, embedder, contacts, goal, profile, signal);
      semantic = true;
      if (similarity.failure) {
        warnings.push(`Some contacts were ranked by rules only. ${similarity.failure} Rank again to finish.`);
      }
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      warnings.push(`Ranked by rules only. ${error.message}`);
    }
  }

  return {
    results: rank(contacts, goal, profile, similarity.values),
    intent: readGoal(goal).wanted,
    semantic,
    warnings,
    truncated: total > MAX_RANKED,
    stats: { embedded: similarity.embedded, cached: similarity.cached },
  };
}
