-- Reply tracking is a second, optional permission. Existing connections stay send-only.
ALTER TABLE gmail_connections ADD COLUMN can_track BOOLEAN NOT NULL DEFAULT false;

-- One Gmail thread started by OutreachAI. Status is derived from these facts, never stored.
CREATE TABLE conversations (
  id                  INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_email       TEXT NOT NULL,       -- the Gmail account that sent it
  thread_id           TEXT,                -- NULL: Gmail never told us, so it cannot be tracked
  contact_id          INTEGER,
  recipient_name      TEXT NOT NULL,
  recipient_email     TEXT NOT NULL,
  company             TEXT NOT NULL DEFAULT '',
  subject             TEXT NOT NULL,
  rfc_message_id      TEXT,                -- Message-ID Gmail actually used, for threading follow-ups
  needs_check         BOOLEAN NOT NULL DEFAULT true,
  change_seq          INTEGER NOT NULL DEFAULT 0, -- bumped with each new flag
  checked_at          TIMESTAMPTZ,
  unavailable         BOOLEAN NOT NULL DEFAULT false, -- thread deleted in Gmail
  manual_outbound_at  TIMESTAMPTZ,         -- the user wrote again from Gmail itself
  closed_at           TIMESTAMPTZ,
  dismissed_at        TIMESTAMPTZ,
  postponed_until     TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, contact_id) REFERENCES contacts (user_id, id) ON DELETE SET NULL (contact_id)
);
CREATE UNIQUE INDEX conversations_thread ON conversations (user_id, account_email, thread_id) WHERE thread_id IS NOT NULL;

ALTER TABLE gmail_sends
  ADD COLUMN conversation_id INTEGER REFERENCES conversations (id) ON DELETE SET NULL,
  ADD COLUMN sent_at TIMESTAMPTZ;
UPDATE gmail_sends SET sent_at = updated_at WHERE status = 'sent';
CREATE INDEX gmail_sends_by_conversation ON gmail_sends (conversation_id);

ALTER TABLE email_drafts
  ADD COLUMN follow_up_of INTEGER,
  ADD FOREIGN KEY (user_id, follow_up_of) REFERENCES conversations (user_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX email_drafts_one_follow_up ON email_drafts (follow_up_of)
  WHERE status IN ('draft', 'approved', 'sending');

-- Headers only: who answered and when. No subject, snippet or body is kept.
CREATE TABLE replies (
  id                INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           INTEGER NOT NULL,
  conversation_id   INTEGER NOT NULL,
  gmail_message_id  TEXT NOT NULL,
  from_email        TEXT NOT NULL,
  from_name         TEXT NOT NULL DEFAULT '',
  kind              TEXT NOT NULL CHECK (kind IN ('reply', 'auto', 'bounce')),
  received_at       TIMESTAMPTZ NOT NULL,
  UNIQUE (user_id, gmail_message_id),
  FOREIGN KEY (user_id, conversation_id) REFERENCES conversations (user_id, id) ON DELETE CASCADE
);
CREATE INDEX replies_by_conversation ON replies (conversation_id);

CREATE TABLE gmail_sync_state (
  user_id        INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  account_email  TEXT,
  history_id     TEXT,          -- Gmail change cursor
  lease_token    TEXT,          -- only one sync per user; expires if the process dies
  lease_until    TIMESTAMPTZ,
  last_sync_at   TIMESTAMPTZ,
  last_status    TEXT CHECK (last_status IN ('ok', 'partial', 'failed')),
  last_error     TEXT
);

CREATE TABLE follow_up_settings (
  user_id        INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  interval_days  INTEGER NOT NULL CHECK (interval_days BETWEEN 1 AND 60)
);

-- Outcomes of scheduled jobs. Counts only, never email data.
CREATE TABLE workflow_runs (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job          TEXT NOT NULL CHECK (job IN ('sync', 'follow_ups')),
  run_key      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  summary      JSONB NOT NULL DEFAULT '{}',
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  UNIQUE (job, run_key)
);
CREATE UNIQUE INDEX workflow_runs_one_running ON workflow_runs (job) WHERE status = 'running';
