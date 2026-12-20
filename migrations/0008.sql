-- A runner on someone's machine. Deleting its row revokes it at once.
CREATE TABLE runners (
 id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE,
 created INTEGER NOT NULL, seen INTEGER
);
CREATE INDEX runners_space ON runners(space);
-- The runner that asked for a job. Only it has the commits and can read the live state.
ALTER TABLE jobs ADD COLUMN runner TEXT;
