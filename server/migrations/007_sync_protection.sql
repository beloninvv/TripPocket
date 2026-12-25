-- Empty until the separate, offline, transactional conversion has succeeded.
-- The API can read the key check but cannot change the storage mode.
CREATE TABLE sync_protection (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  key_check text NOT NULL
);
REVOKE ALL ON sync_protection FROM PUBLIC;
GRANT SELECT ON sync_protection TO trippocket_app;

CREATE TABLE sync_owner_keys (
  owner_id text PRIMARY KEY REFERENCES sync_state(owner_id) ON DELETE CASCADE,
  -- Never accept a restore missing the protection marker. Conversion
  -- inserts the marker last, immediately before committing.
  protected boolean NOT NULL DEFAULT true REFERENCES sync_protection(singleton)
    DEFERRABLE INITIALLY DEFERRED,
  wrapped_key text NOT NULL
);
ALTER TABLE sync_owner_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_owner_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_owner_keys FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));
REVOKE ALL ON sync_owner_keys FROM PUBLIC;
GRANT SELECT, INSERT ON sync_owner_keys TO trippocket_app;

-- An edge may only connect two live records of the same owner. A tombstone
-- changes the referenced key and is rejected while any child still exists.
ALTER TABLE sync_records ADD UNIQUE (owner_id, entity, record_key, deleted);
CREATE TABLE sync_edges (
  owner_id text NOT NULL,
  child_entity text NOT NULL,
  child_key text NOT NULL,
  parent_entity text NOT NULL,
  parent_key text NOT NULL,
  deleted boolean NOT NULL DEFAULT false CHECK (NOT deleted),
  PRIMARY KEY (owner_id, child_entity, child_key, parent_entity),
  FOREIGN KEY (owner_id, child_entity, child_key, deleted)
    REFERENCES sync_records (owner_id, entity, record_key, deleted) ON DELETE CASCADE,
  FOREIGN KEY (owner_id, parent_entity, parent_key, deleted)
    REFERENCES sync_records (owner_id, entity, record_key, deleted) ON DELETE CASCADE
);
CREATE INDEX sync_edges_parents ON sync_edges (owner_id, parent_entity, parent_key);
ALTER TABLE sync_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_edges FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sync_edges FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));
REVOKE ALL ON sync_edges FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON sync_edges TO trippocket_app;

-- Block accidental writes by a pre-conversion API to the old projections.
CREATE FUNCTION reject_legacy_projection() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT FROM public.sync_protection) THEN
    RAISE EXCEPTION 'Legacy sync projections disabled';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION reject_legacy_projection() FROM PUBLIC;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['spheres','categories','trips','transactions',
    'templates','rates','funds','fund_entries','settings'] LOOP
    EXECUTE format('CREATE TRIGGER protected_storage BEFORE INSERT OR UPDATE
      ON %I FOR EACH ROW EXECUTE FUNCTION reject_legacy_projection()', t);
  END LOOP;
END;
$$;

-- Pre-007 clients cannot append deletes to a protected history either.
-- pg_restore uses a separate operator role and may load tables in any order.
CREATE FUNCTION check_sync_writer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user = 'trippocket_app' AND EXISTS (SELECT FROM public.sync_protection)
    AND (current_setting('app.sync_protection', true) IS DISTINCT FROM 'v1'
      OR (NEW.data IS NOT NULL AND jsonb_typeof(NEW.data) <> 'string')) THEN
    RAISE EXCEPTION 'Protected sync writer required';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION check_sync_writer() FROM PUBLIC;
CREATE TRIGGER protected_writer BEFORE INSERT ON sync_journal
  FOR EACH ROW EXECUTE FUNCTION check_sync_writer();
CREATE TRIGGER protected_record_writer BEFORE INSERT OR UPDATE ON sync_records
  FOR EACH ROW EXECUTE FUNCTION check_sync_writer();
