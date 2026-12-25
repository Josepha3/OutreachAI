import type { Resume } from "./api";

// Unsaved resume edits, per user, so an expired session does not lose them.
// Kept in memory only: resume details never go into browser storage.
export const drafts = new Map<number, Resume>();

// Picked but not yet saved contacts, per user.
export const unsavedPicks = new Map<number, number[]>();

// Unsaved email edits: user id, then draft id. `version` is the draft they were typed over.
export type EmailEdit = { version: number; subject: string; body: string };
export const unsavedEmails = new Map<number, Map<number, EmailEdit>>();
