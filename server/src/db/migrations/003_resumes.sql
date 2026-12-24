-- One reviewed profile per user. The PDF and its raw text are deliberately not stored.
CREATE TABLE resumes (
  user_id     INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  filename    TEXT NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 200),
  profile     JSONB NOT NULL CHECK (jsonb_typeof(profile) = 'object'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
