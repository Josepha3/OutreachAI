-- One connected Gmail account per user. Tokens are stored encrypted only.
CREATE TABLE gmail_connections (
  user_id            INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  google_sub         TEXT NOT NULL,
  email              TEXT NOT NULL,
  refresh_token_enc  TEXT NOT NULL,
  access_token_enc   TEXT NOT NULL,
  access_expires_at  TIMESTAMPTZ NOT NULL,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reconnect')),
  connected_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Short-lived, single-use record of a consent screen in progress.
CREATE TABLE gmail_oauth_states (
  state_hash     BYTEA PRIMARY KEY,
  cookie_hash    BYTEA NOT NULL,
  session_hash   BYTEA NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  code_verifier  TEXT NOT NULL,
  used           BOOLEAN NOT NULL DEFAULT false,
  expires_at     TIMESTAMPTZ NOT NULL
);

-- 'sending' locks a draft while a real send is in progress or its outcome is unknown.
ALTER TABLE email_drafts
  DROP CONSTRAINT email_drafts_status_check,
  ADD CONSTRAINT email_drafts_status_check CHECK (status IN ('draft', 'approved', 'rejected', 'sending', 'sent'));
DROP INDEX email_drafts_one_open;
CREATE UNIQUE INDEX email_drafts_one_open ON email_drafts (user_id, contact_id)
  WHERE status IN ('draft', 'approved', 'sending');

-- Every attempt to send a real email, with a snapshot of exactly what was handed to Gmail.
CREATE TABLE gmail_sends (
  id                INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  draft_id          INTEGER REFERENCES email_drafts (id) ON DELETE SET NULL,
  sender_email      TEXT NOT NULL,
  recipient_name    TEXT NOT NULL,
  recipient_email   TEXT NOT NULL,
  subject           TEXT NOT NULL,
  body              TEXT NOT NULL,
  message_id        TEXT NOT NULL UNIQUE, -- our own Message-ID header
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  gmail_message_id  TEXT,
  gmail_thread_id   TEXT,
  error             TEXT,
  resolved_by_user  BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The database itself refuses a second live attempt for a draft.
CREATE UNIQUE INDEX gmail_sends_one_live ON gmail_sends (draft_id) WHERE status <> 'failed';
CREATE INDEX gmail_sends_by_user ON gmail_sends (user_id, created_at DESC);
