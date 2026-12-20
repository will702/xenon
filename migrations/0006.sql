-- Ledger format 2 also seals who acted and the hash of the stored report.
-- `mark` equals `head` only when the writer used format 2, so older code that
-- knows nothing about it can still write valid format 1 entries after a rollback.
ALTER TABLE spaces ADD COLUMN mark TEXT;
ALTER TABLE spaces ADD COLUMN actor TEXT;
ALTER TABLE spaces ADD COLUMN evidence TEXT;
ALTER TABLE history ADD COLUMN format INTEGER;
ALTER TABLE history ADD COLUMN actor TEXT;
ALTER TABLE history ADD COLUMN evidence TEXT;
DROP TRIGGER record_start;
DROP TRIGGER record_change;
CREATE TRIGGER record_start AFTER INSERT ON spaces WHEN NEW.head IS NOT NULL BEGIN
 INSERT INTO history(space,version,event,created,prev,digest,hash,format,actor,evidence)
 VALUES(NEW.id, NEW.version, NEW.event, NEW.changed,
  '0000000000000000000000000000000000000000000000000000000000000000', NEW.digest, NEW.head,
  CASE WHEN NEW.mark = NEW.head THEN 2 END,
  CASE WHEN NEW.mark = NEW.head THEN NEW.actor END,
  CASE WHEN NEW.mark = NEW.head THEN NEW.evidence END);
END;
CREATE TRIGGER record_change AFTER UPDATE ON spaces BEGIN
 INSERT INTO history(space,version,event,created,prev,digest,hash,format,actor,evidence)
 VALUES(NEW.id, NEW.version, NEW.event, coalesce(NEW.changed, CURRENT_TIMESTAMP),
  coalesce(OLD.head, '0000000000000000000000000000000000000000000000000000000000000000'), NEW.digest, NEW.head,
  CASE WHEN NEW.mark = NEW.head THEN 2 END,
  CASE WHEN NEW.mark = NEW.head THEN NEW.actor END,
  CASE WHEN NEW.mark = NEW.head THEN NEW.evidence END);
END;
-- Signed lists of ledger heads, published outside this server.
CREATE TABLE checkpoints (
 n INTEGER PRIMARY KEY, created TEXT NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL,
 key TEXT NOT NULL, git TEXT, log TEXT
);
CREATE TABLE anchors (
 space TEXT NOT NULL, version INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(space,version)
);
