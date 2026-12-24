import { z } from "zod";

/** Size limits shared by saving and by cleaning model output. */
export const limits = {
  short: 100,
  long: 600,
  bullet: 300,
  skills: 60,
  technologies: 20,
  highlights: 6,
  entries: 12,
};

// Half an emoji (a lone surrogate) is replaced: PostgreSQL rejects it inside JSONB.
const clean = (max: number) =>
  z
    .string()
    .transform((v) => v.toWellFormed())
    .pipe(
      z
        .string()
        .trim()
        .max(max, `Keep this under ${max} characters`)
        .refine((v) => !v.includes("\0"), "Invalid character"),
    );

/** A list of strings. Blank lines from the editor are dropped. */
const list = (items: number, length: number) =>
  z
    .array(clean(length))
    .transform((values) => values.filter(Boolean))
    .pipe(z.array(z.string()).max(items, `At most ${items} items`));

const entries = <T extends z.ZodType>(entry: T) => z.array(entry).max(limits.entries, `At most ${limits.entries} entries`);
const short = clean(limits.short);

/** What Phase 5 will read. Change `version` if the shape ever changes. */
export const profileSchema = z.object({
  version: z.literal(1),
  technicalSkills: list(limits.skills, limits.short),
  programmingLanguages: list(limits.skills, limits.short),
  frameworks: list(limits.skills, limits.short),
  interests: list(limits.skills, limits.short),
  education: entries(z.object({ school: short, degree: short, field: short, dates: short })),
  experience: entries(
    z.object({ title: short, organization: short, dates: short, highlights: list(limits.highlights, limits.bullet) }),
  ),
  projects: entries(
    z.object({ name: short, description: clean(limits.long), technologies: list(limits.technologies, limits.short) }),
  ),
});

export type Profile = z.infer<typeof profileSchema>;

export const saveResumeSchema = z.object({
  filename: clean(200).pipe(z.string().min(1, "File name is required")),
  profile: profileSchema,
});
