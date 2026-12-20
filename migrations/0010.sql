-- A production site that a runner may check, once its owner is proven.
CREATE TABLE sites (
 space TEXT NOT NULL, host TEXT NOT NULL, token TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 verified INTEGER, how TEXT, checked INTEGER, live TEXT, results TEXT, created INTEGER NOT NULL,
 PRIMARY KEY(space, host)
);
