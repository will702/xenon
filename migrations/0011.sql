-- The runner that last asked about this site, so a check started from the web goes to one that knows it.
ALTER TABLE sites ADD COLUMN runner TEXT;
