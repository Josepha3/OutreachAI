-- Lets other tables require that a contact belongs to the same user.
ALTER TABLE contacts ADD CONSTRAINT contacts_owner_id UNIQUE (user_id, id);

CREATE TABLE sender_settings (
  user_id  INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  name     TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100)
);

CREATE TABLE email_drafts (
  id               INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  contact_id       INTEGER, -- becomes NULL if the contact is deleted
  recipient_name   TEXT NOT NULL,
  recipient_email  TEXT NOT NULL,
  purpose          TEXT NOT NULL CHECK (purpose IN ('internship', 'networking', 'referral')),
  subject          TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 150),
  body             TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 3000),
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'sent')),
  version          INTEGER NOT NULL DEFAULT 1, -- changes with every edit or status change
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, contact_id) REFERENCES contacts (user_id, id) ON DELETE SET NULL (contact_id)
);
-- At most one unsent, unrejected draft for each contact.
CREATE UNIQUE INDEX email_drafts_one_open ON email_drafts (user_id, contact_id) WHERE status IN ('draft', 'approved');
CREATE INDEX email_drafts_by_user ON email_drafts (user_id, id DESC);

-- The simulated mailbox: a permanent snapshot of what was "sent". Nothing leaves the computer.
CREATE TABLE sent_messages (
  id               INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  draft_id         INTEGER NOT NULL UNIQUE REFERENCES email_drafts (id) ON DELETE CASCADE,
  recipient_name   TEXT NOT NULL,
  recipient_email  TEXT NOT NULL,
  subject          TEXT NOT NULL,
  body             TEXT NOT NULL,
  mode             TEXT NOT NULL DEFAULT 'simulated' CHECK (mode = 'simulated'),
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
