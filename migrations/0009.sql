-- One attempt to fix one finding. Code and test output stay on the runner's machine.
CREATE TABLE fixes (
 id TEXT PRIMARY KEY, space TEXT NOT NULL, runner TEXT NOT NULL, finding TEXT NOT NULL,
 repository TEXT NOT NULL, branch TEXT, base TEXT NOT NULL, target TEXT, model TEXT NOT NULL,
 cause TEXT, summary TEXT, risk TEXT, reasons TEXT, stopped TEXT, verdict TEXT, created INTEGER NOT NULL
);
CREATE INDEX fixes_space ON fixes(space, created);
-- Each state is reached separately and has its own evidence, tied to one commit.
CREATE TABLE proofs (
 fix TEXT NOT NULL, space TEXT NOT NULL, state TEXT NOT NULL, target TEXT NOT NULL,
 evidence TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(fix, state)
);
CREATE INDEX proofs_space ON proofs(space);
