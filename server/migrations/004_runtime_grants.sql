-- Least-privilege grants for the runtime role.
-- This migration assumes the role trippocket_app was provisioned outside the
-- migration (see server/docker/init/00-roles.sh). The runtime role must not be
-- a superuser, must not have BYPASSRLS, and must not own any table.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO trippocket_app;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

-- Better Auth tables are accessed only by trusted server code. They are not
-- tenant-scoped by RLS; business tables below are.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON "user", "session", account, verification, "rateLimit"
  TO trippocket_app;

-- The app checks the applied migration set during startup/readiness.
GRANT SELECT ON schema_migrations TO trippocket_app;

-- Business tables are tenant-isolated by RLS. The runtime needs DML but no DDL.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON spheres, categories, trips, transactions, templates, rates, funds,
     fund_entries, settings
  TO trippocket_app;

GRANT EXECUTE ON FUNCTION app_is_email_invited(text) TO trippocket_app;
GRANT EXECUTE ON FUNCTION app_consume_otp_send(text, text, integer, integer, integer, integer)
  TO trippocket_app;
GRANT EXECUTE ON FUNCTION app_reserve_otp_verify(text, text, integer, integer, integer)
  TO trippocket_app;
GRANT EXECUTE ON FUNCTION app_record_otp_verify_result(bigint, boolean)
  TO trippocket_app;
