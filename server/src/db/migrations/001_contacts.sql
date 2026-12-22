-- Phase 1 table. IF NOT EXISTS lets databases created in Phase 1 pass through.
CREATE TABLE IF NOT EXISTS contacts (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  email       TEXT NOT NULL CHECK (email = lower(email)),
  company     TEXT NOT NULL DEFAULT '',
  role        TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT contacts_email_unique UNIQUE (email)
);
