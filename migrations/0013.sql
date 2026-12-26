-- Where a workspace's events go. The URL is sealed and never shown again.
CREATE TABLE hooks (
 id TEXT PRIMARY KEY, space TEXT NOT NULL, kind TEXT NOT NULL, host TEXT NOT NULL, events TEXT NOT NULL,
 sealed TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, failed TEXT, sent INTEGER, created INTEGER NOT NULL
);
CREATE INDEX hooks_space ON hooks(space);
-- One row per event and hook, written in the same batch as the change it reports.
CREATE TABLE outbox (
 event TEXT NOT NULL, hook TEXT NOT NULL, space TEXT NOT NULL, body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL,
 last TEXT, created INTEGER NOT NULL, PRIMARY KEY(event, hook)
);
CREATE INDEX outbox_due ON outbox(status, next);
CREATE INDEX outbox_hook ON outbox(hook, status);
