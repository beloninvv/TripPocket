-- Invitation allowlist and persistent, atomic OTP abuse counters.
-- The runtime role can only call the SECURITY DEFINER functions below; it has
-- no direct SELECT/INSERT/DELETE privilege on these tables (see 004).

CREATE TABLE allowed_emails (
  email      text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text,
  note       text,
  CONSTRAINT allowed_emails_normalized CHECK (email = lower(btrim(email)))
);

CREATE TABLE otp_send_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email      text NOT NULL,
  ip         text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT otp_send_events_email_normalized CHECK (email = lower(btrim(email)))
);

CREATE INDEX otp_send_events_email_created_idx
  ON otp_send_events (email, created_at DESC);
CREATE INDEX otp_send_events_ip_created_idx
  ON otp_send_events (ip, created_at DESC);
CREATE INDEX otp_send_events_created_idx
  ON otp_send_events (created_at DESC);

CREATE TABLE otp_verify_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email      text NOT NULL,
  ip         text NOT NULL,
  success    boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT otp_verify_events_email_normalized CHECK (email = lower(btrim(email)))
);

CREATE INDEX otp_verify_events_email_created_idx
  ON otp_verify_events (email, created_at DESC);
CREATE INDEX otp_verify_events_ip_created_idx
  ON otp_verify_events (ip, created_at DESC);

CREATE FUNCTION app_is_email_invited(p_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.allowed_emails WHERE email = p_email
  )
$$;

-- Atomically enforces cooldown, per-email, per-IP and global send limits.
-- The advisory lock serializes all OTP sends, which is acceptable at this
-- volume and makes the global daily counter race-free across processes.
CREATE FUNCTION app_consume_otp_send(
  p_email text,
  p_ip text,
  p_cooldown_seconds integer,
  p_email_hourly integer,
  p_ip_hourly integer,
  p_global_daily integer
)
RETURNS TABLE (allowed boolean, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_email IS NULL OR btrim(p_email) = '' OR p_email <> lower(btrim(p_email)) THEN
    RETURN QUERY SELECT false, 'invalid_email';
    RETURN;
  END IF;
  IF p_ip IS NULL OR btrim(p_ip) = '' THEN
    RETURN QUERY SELECT false, 'invalid_ip';
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('trippocket:otp-send:v1', 8811));

  IF EXISTS (
    SELECT 1
    FROM public.otp_send_events
    WHERE email = p_email
      AND created_at > v_now - make_interval(secs => p_cooldown_seconds)
  ) THEN
    RETURN QUERY SELECT false, 'cooldown';
    RETURN;
  END IF;

  IF (
    SELECT count(*)
    FROM public.otp_send_events
    WHERE email = p_email
      AND created_at > v_now - interval '1 hour'
  ) >= p_email_hourly THEN
    RETURN QUERY SELECT false, 'email_hour_window';
    RETURN;
  END IF;

  IF (
    SELECT count(*)
    FROM public.otp_send_events
    WHERE ip = p_ip
      AND created_at > v_now - interval '1 hour'
  ) >= p_ip_hourly THEN
    RETURN QUERY SELECT false, 'ip_hour_window';
    RETURN;
  END IF;

  IF (
    SELECT count(*)
    FROM public.otp_send_events
    WHERE created_at > v_now - interval '1 day'
  ) >= p_global_daily THEN
    RETURN QUERY SELECT false, 'global_day_window';
    RETURN;
  END IF;

  INSERT INTO public.otp_send_events (email, ip, created_at)
  VALUES (p_email, p_ip, v_now);

  RETURN QUERY SELECT true, 'ok';
END;
$$;

-- Reserves one verification attempt. The row is inserted immediately so
-- concurrent attempts cannot bypass the window counters. The caller records
-- the result afterwards with app_record_otp_verify_result.
CREATE FUNCTION app_reserve_otp_verify(
  p_email text,
  p_ip text,
  p_window_seconds integer,
  p_email_max_attempts integer,
  p_ip_max_attempts integer
)
RETURNS TABLE (allowed boolean, reason text, attempt_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_window_start timestamptz := clock_timestamp() - make_interval(secs => p_window_seconds);
  v_attempt_id bigint;
BEGIN
  IF p_email IS NULL OR btrim(p_email) = '' OR p_email <> lower(btrim(p_email)) THEN
    RETURN QUERY SELECT false, 'invalid_email', NULL::bigint;
    RETURN;
  END IF;
  IF p_ip IS NULL OR btrim(p_ip) = '' THEN
    RETURN QUERY SELECT false, 'invalid_ip', NULL::bigint;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('trippocket:otp-verify:v1', 8812));

  -- Denied attempts are not persisted. The row would only consume storage and
  -- the existing allowed-attempt rows already keep the window decision stable.
  -- Successful verifications are excluded so ordinary sign-ins do not consume
  -- the brute-force budget; pending reservations and failures still count.
  IF (
    SELECT count(*)
    FROM public.otp_verify_events
    WHERE email = p_email
      AND created_at > v_window_start
      AND success IS NOT TRUE
  ) >= p_email_max_attempts THEN
    RETURN QUERY SELECT false, 'email_window', NULL::bigint;
    RETURN;
  END IF;

  IF (
    SELECT count(*)
    FROM public.otp_verify_events
    WHERE ip = p_ip
      AND created_at > v_window_start
      AND success IS NOT TRUE
  ) >= p_ip_max_attempts THEN
    RETURN QUERY SELECT false, 'ip_window', NULL::bigint;
    RETURN;
  END IF;

  INSERT INTO public.otp_verify_events (email, ip, created_at)
  VALUES (p_email, p_ip, v_now)
  RETURNING id INTO v_attempt_id;

  RETURN QUERY SELECT true, 'ok', v_attempt_id;
END;
$$;

CREATE FUNCTION app_record_otp_verify_result(
  p_attempt_id bigint,
  p_success boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.otp_verify_events
  SET success = p_success
  WHERE id = p_attempt_id;
END;
$$;
