-- Server-side offline-first sync state.
--
-- The business tables remain the canonical current rows. These four tables add
-- the protocol metadata that cannot be derived safely from them:
--
--   * sync_state      one row per owner; next_cursor is the last journal seq
--                     allocated for that owner. Push locks this row for the
--                     whole transaction, so journal order equals commit order
--                     and a pull can never skip a late commit with a smaller
--                     sequence.
--   * sync_records    current protocol version and tombstone for every
--                     (owner, entity, key), including deleted rows.
--   * sync_journal    append-only commit-ordered change log. It is not pruned
--                     during the pilot, so a new device can rebuild from
--                     cursor 0.
--   * sync_operations durable idempotency keyed by (owner, operation_id).
--
-- All four tables are tenant-scoped with FORCE RLS and the same composite
-- owner policy as the business tables. The runtime role receives only the DML
-- it needs; it cannot delete journal or idempotency history.

CREATE TABLE sync_state (
  owner_id    text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  next_cursor bigint NOT NULL DEFAULT 0 CHECK (next_cursor >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sync_records (
  owner_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  entity     text NOT NULL CHECK (entity IN (
    'spheres', 'categories', 'trips', 'transactions', 'templates',
    'rates', 'funds', 'fund_entries', 'settings'
  )),
  record_key text NOT NULL CHECK (char_length(record_key) BETWEEN 1 AND 255),
  version    bigint NOT NULL CHECK (version >= 1),
  deleted    boolean NOT NULL DEFAULT false,
  data       jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, entity, record_key),
  CHECK ((deleted AND data IS NULL) OR (NOT deleted AND data IS NOT NULL))
);

CREATE TABLE sync_journal (
  owner_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  seq        bigint NOT NULL CHECK (seq >= 1),
  entity     text NOT NULL CHECK (entity IN (
    'spheres', 'categories', 'trips', 'transactions', 'templates',
    'rates', 'funds', 'fund_entries', 'settings'
  )),
  record_key text NOT NULL CHECK (char_length(record_key) BETWEEN 1 AND 255),
  version    bigint NOT NULL CHECK (version >= 1),
  kind       text NOT NULL CHECK (kind IN ('put', 'delete')),
  data       jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, seq),
  CHECK ((kind = 'delete' AND data IS NULL) OR (kind = 'put' AND data IS NOT NULL))
);

CREATE TABLE sync_operations (
  owner_id     text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  operation_id text NOT NULL CHECK (char_length(operation_id) BETWEEN 1 AND 128),
  fingerprint  text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  result       jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, operation_id)
);

ALTER TABLE sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_state
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE sync_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_records
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE sync_journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_journal FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_journal
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE sync_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_operations
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

REVOKE ALL ON sync_state, sync_records, sync_journal, sync_operations FROM PUBLIC;

-- Least privilege: state needs upsert, records need upsert, journal and
-- idempotency history are append-only from the runtime's point of view.
GRANT SELECT, INSERT, UPDATE ON sync_state TO trippocket_app;
GRANT SELECT, INSERT, UPDATE ON sync_records TO trippocket_app;
GRANT SELECT, INSERT ON sync_journal TO trippocket_app;
GRANT SELECT, INSERT ON sync_operations TO trippocket_app;
