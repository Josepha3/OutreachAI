-- A thread Gmail could not return is retried later, but must not look as if it was checked.
ALTER TABLE conversations ADD COLUMN failed_at TIMESTAMPTZ;
