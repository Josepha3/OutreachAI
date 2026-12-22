CREATE TABLE users (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash  TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  BYTEA PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);

-- Block writes from a still-running old server while rows are moved.
LOCK TABLE contacts IN ACCESS EXCLUSIVE MODE;

-- Phase 1 contacts have no owner. Park them until an account claims them.
CREATE TABLE unclaimed_contacts AS
  SELECT name, email, company, role, created_at FROM contacts;
DELETE FROM contacts;

ALTER TABLE contacts
  ADD COLUMN user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  DROP CONSTRAINT contacts_email_unique,
  ADD CONSTRAINT contacts_user_email_unique UNIQUE (user_id, email);
