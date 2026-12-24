import type { Resume } from "./api";

// Unsaved resume edits, per user, so an expired session does not lose them.
// Kept in memory only: resume details never go into browser storage.
export const drafts = new Map<number, Resume>();

// Picked but not yet saved contacts, per user.
export const unsavedPicks = new Map<number, number[]>();
