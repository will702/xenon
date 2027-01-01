-- Services a workspace connects in the web: trackers and sources of findings.
-- The token is sealed under the server's secret and never shown again.
CREATE TABLE integrations (
 id TEXT PRIMARY KEY, space TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL,
 config TEXT NOT NULL, sealed TEXT NOT NULL, used INTEGER, failed TEXT, created INTEGER NOT NULL,
 UNIQUE(space, name)
);
