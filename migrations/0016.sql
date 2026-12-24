-- An engagement: what the runner tells while it runs, and how it ended. Its status is in jobs and steps.
-- `started` is set with the ledger entry that says it began; `report` is where a report waits for a person.
CREATE TABLE engagements (
 job TEXT PRIMARY KEY, space TEXT NOT NULL, progress TEXT, started INTEGER, result TEXT, report TEXT, created INTEGER NOT NULL
);
CREATE INDEX engagements_space ON engagements(space);
-- Which tools a runner has, so an engagement is only offered to a runner that can run it.
ALTER TABLE runners ADD COLUMN belt TEXT;
