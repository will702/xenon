-- One copy of a ticket per tracker. A second send finds this row, or the marker in the tracker.
CREATE TABLE exports (
 space TEXT NOT NULL, ticket TEXT NOT NULL, tracker TEXT NOT NULL, url TEXT NOT NULL, job TEXT NOT NULL,
 created INTEGER NOT NULL, PRIMARY KEY(space, ticket, tracker)
);
-- The trackers a runner's projects.json names: [{ name, kind, host, sharePath }].
ALTER TABLE runners ADD COLUMN trackers TEXT;
