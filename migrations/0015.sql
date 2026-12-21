-- A probe the fix agent suggested. A draft: it does nothing until a person signs it through set-probe.
ALTER TABLE fixes ADD COLUMN probe TEXT;
