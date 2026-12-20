-- One model run at a time per workspace. Not on `spaces`: every update there
-- writes a ledger entry.
CREATE TABLE leases (
 space TEXT PRIMARY KEY, holder TEXT NOT NULL, expires INTEGER NOT NULL
);
