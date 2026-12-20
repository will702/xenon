-- Accounts. A workspace without an owner is a guest workspace and still expires.
CREATE TABLE users (id TEXT PRIMARY KEY, created INTEGER NOT NULL);
CREATE TABLE passkeys (
 id TEXT PRIMARY KEY, user TEXT NOT NULL, key TEXT NOT NULL, counter INTEGER NOT NULL,
 transports TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX passkeys_user ON passkeys(user);
-- `id` is the hash of the cookie. `verified` is when the passkey was last used.
CREATE TABLE sessions (
 id TEXT PRIMARY KEY, user TEXT NOT NULL, space TEXT NOT NULL,
 verified INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user);
-- Each challenge is deleted when it is read, so it works once.
CREATE TABLE challenges (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, user TEXT, space TEXT, expires INTEGER NOT NULL
);
ALTER TABLE spaces ADD COLUMN owner TEXT;
CREATE INDEX spaces_owner ON spaces(owner);
