-- Synthetic SQLite only. Never apply from a request or the release schema.
CREATE TABLE IF NOT EXISTS client_operating_events (
  tenant_slug TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK (rev >= 0),
  prev_hash TEXT,
  kind TEXT NOT NULL,
  head TEXT,
  served TEXT,
  body TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  PRIMARY KEY (tenant_slug, rev),
  UNIQUE (tenant_slug, event_hash)
);
CREATE UNIQUE INDEX IF NOT EXISTS client_operating_publication
  ON client_operating_events (tenant_slug, head) WHERE kind = 'publish';
CREATE TRIGGER IF NOT EXISTS operating_append BEFORE INSERT ON client_operating_events
WHEN NEW.rev <> (SELECT coalesce(max(rev), -1) + 1 FROM client_operating_events WHERE tenant_slug = NEW.tenant_slug)
BEGIN SELECT RAISE(ABORT, 'out of sequence'); END;
CREATE TRIGGER IF NOT EXISTS operating_no_update BEFORE UPDATE ON client_operating_events
BEGIN SELECT RAISE(ABORT, 'immutable'); END;
CREATE TRIGGER IF NOT EXISTS operating_no_delete BEFORE DELETE ON client_operating_events
BEGIN SELECT RAISE(ABORT, 'immutable'); END;
