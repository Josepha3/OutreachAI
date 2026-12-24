-- The user's latest outreach goal.
CREATE TABLE outreach_goals (
  user_id     INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  goal        TEXT NOT NULL CHECK (char_length(goal) BETWEEN 10 AND 500),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cache of contact embeddings. Ownership follows the contact, and deleting it deletes the cache.
CREATE TABLE contact_embeddings (
  contact_id    INTEGER PRIMARY KEY REFERENCES contacts (id) ON DELETE CASCADE,
  content_hash  TEXT NOT NULL, -- hash of model + embedded text: a change to either is a miss
  embedding     REAL[] NOT NULL
);

-- Contacts picked for email drafting (Phase 6).
CREATE TABLE contact_selections (
  contact_id  INTEGER PRIMARY KEY REFERENCES contacts (id) ON DELETE CASCADE
);
