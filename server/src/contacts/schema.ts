import { z } from "zod";
import { emailSchema } from "../validation.js";

// PostgreSQL cannot store NUL characters; reject them here rather than fail later.
const text = z.string().trim().max(100).refine((value) => !value.includes("\0"), "Invalid character");
const optionalText = text.default("");

export const newContactSchema = z.object({
  name: text.pipe(z.string().min(1, "Name is required")),
  email: emailSchema,
  company: optionalText,
  role: optionalText,
});

export type NewContact = z.infer<typeof newContactSchema>;
export type Contact = NewContact & { id: number; createdAt: string };
