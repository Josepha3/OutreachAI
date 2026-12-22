import { z } from "zod";
import { emailSchema } from "../validation.js";

// Length matters more than symbols. 15+ because the password is the only factor.
export const passwordSchema = z
  .string()
  .min(15, "Password must be at least 15 characters")
  .max(128, "Password must be at most 128 characters");

export const registerSchema = z.object({ email: emailSchema, password: passwordSchema });
// Login only bounds the size, so changing the policy never locks anyone out.
export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
