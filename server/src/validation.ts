import { z } from "zod";

/** Normalise before validating so " A@X.com " and "a@x.com" are the same address. */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a valid email address"));
