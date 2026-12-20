-- Durable jobs. A step is held with a lease, so a runner that dies frees it.
CREATE TABLE jobs (
 id TEXT PRIMARY KEY, space TEXT NOT NULL, kind TEXT NOT NULL,
 repository TEXT NOT NULL, domain TEXT NOT NULL, environment TEXT NOT NULL,
 status TEXT NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL
);
CREATE INDEX jobs_space ON jobs(space, status);
CREATE TABLE steps (
 job TEXT NOT NULL, n INTEGER NOT NULL, space TEXT NOT NULL, action TEXT NOT NULL,
 plan TEXT NOT NULL, hash TEXT NOT NULL, base TEXT, target TEXT, status TEXT NOT NULL DEFAULT 'pending',
 attempts INTEGER NOT NULL DEFAULT 0, holder TEXT, lease INTEGER, output TEXT,
 PRIMARY KEY(job,n)
);
-- `text` is the exact approval that the passkey signs. Its ID is a nonce, used once.
CREATE TABLE approvals (
 id TEXT PRIMARY KEY, job TEXT NOT NULL, n INTEGER NOT NULL, space TEXT NOT NULL,
 user TEXT NOT NULL, text TEXT NOT NULL, expires INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', passkey TEXT, response TEXT
);
CREATE INDEX approvals_step ON approvals(job, n);
