-- Bounded retention for authentication state.
--
-- Unlike the business tables this function is owned by the migration role and
-- is not executable by the runtime role. It is invoked by the explicit
-- `npm run admin -- maintenance prune` command, which can be scheduled.
--
-- Safety rules:
--   * Never delete OTP limit events inside a configured active window. Send
--     windows are at most the global daily window (24 h) and verify windows
--     are capped at 24 h by OTP_VERIFY_WINDOW_SECONDS, so both retentions are
--     clamped to at least 24 h. Counters used by a live window are preserved.
--   * Expired challenges/sessions only. Live verification rows and sessions
--     are never touched.
--   * Every statement is limited to p_batch_limit rows so a maintenance run
--     cannot hold long locks or bloat one transaction.

CREATE INDEX otp_verify_events_created_idx
  ON otp_verify_events (created_at);

CREATE FUNCTION app_prune_auth_state(
  p_send_retention_seconds integer DEFAULT 604800,
  p_verify_retention_seconds integer DEFAULT 604800,
  p_session_grace_seconds integer DEFAULT 0,
  p_batch_limit integer DEFAULT 5000
)
RETURNS TABLE (
  verification_deleted bigint,
  sessions_deleted bigint,
  send_events_deleted bigint,
  verify_events_deleted bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer;
  v_send_keep integer;
  v_verify_keep integer;
  v_session_grace integer;
BEGIN
  v_limit := GREATEST(1, LEAST(COALESCE(p_batch_limit, 5000), 100000));
  v_send_keep := GREATEST(COALESCE(p_send_retention_seconds, 604800), 86400);
  v_verify_keep := GREATEST(COALESCE(p_verify_retention_seconds, 604800), 86400);
  v_session_grace := GREATEST(COALESCE(p_session_grace_seconds, 0), 0);

  WITH doomed AS (
    SELECT id
    FROM public.verification
    WHERE "expiresAt" < v_now - make_interval(secs => v_session_grace)
    ORDER BY "expiresAt"
    LIMIT v_limit
  )
  DELETE FROM public.verification AS v
  USING doomed
  WHERE v.id = doomed.id;
  GET DIAGNOSTICS verification_deleted = ROW_COUNT;

  WITH doomed AS (
    SELECT id
    FROM public."session"
    WHERE "expiresAt" < v_now - make_interval(secs => v_session_grace)
    ORDER BY "expiresAt"
    LIMIT v_limit
  )
  DELETE FROM public."session" AS s
  USING doomed
  WHERE s.id = doomed.id;
  GET DIAGNOSTICS sessions_deleted = ROW_COUNT;

  WITH doomed AS (
    SELECT id
    FROM public.otp_send_events
    WHERE created_at < v_now - make_interval(secs => v_send_keep)
    ORDER BY created_at
    LIMIT v_limit
  )
  DELETE FROM public.otp_send_events AS e
  USING doomed
  WHERE e.id = doomed.id;
  GET DIAGNOSTICS send_events_deleted = ROW_COUNT;

  WITH doomed AS (
    SELECT id
    FROM public.otp_verify_events
    WHERE created_at < v_now - make_interval(secs => v_verify_keep)
    ORDER BY created_at
    LIMIT v_limit
  )
  DELETE FROM public.otp_verify_events AS e
  USING doomed
  WHERE e.id = doomed.id;
  GET DIAGNOSTICS verify_events_deleted = ROW_COUNT;

  RETURN NEXT;
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION app_prune_auth_state(integer, integer, integer, integer) FROM PUBLIC;
