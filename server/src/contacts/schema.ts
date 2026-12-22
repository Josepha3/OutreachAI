import { z } from "zod";

const optionalText = z.string().trim().max(100).default("");

export const newContactSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  // Normalise before validating so " A@X.com " and "a@x.com" are the same person.
  email: z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a valid email address")),
  company: optionalText,
  role: optionalText,
});

export type NewContact = z.infer<typeof newContactSchema>;
export type Contact = NewContact & { id: number; createdAt: string };
