-- Private by default. Only the operator can enable signup for a specific
-- origin, addressed to an existing verified member. No public admin API.
CREATE TABLE registration_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  origin text NOT NULL,
  recipient text NOT NULL REFERENCES "user"(email) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE blocked_emails (
  email text PRIMARY KEY CHECK (email = lower(btrim(email)))
);

-- A durable first-session receipt, separate from optional analytics.
-- No OTP, session token, IP address or copy of the user's email is stored.
CREATE TABLE signup_notices (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  notice_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  state text NOT NULL CHECK (state IN ('skip','pending','sending','sent','failed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  next_attempt timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signup_notices_due ON signup_notices(next_attempt) WHERE state = 'pending';
-- An existing wallet signing in again after migration must never produce a notification.
INSERT INTO signup_notices(user_id, state) SELECT id, 'skip' FROM "user";

CREATE FUNCTION app_registration_open(p_origin text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.registration_policy p
    JOIN public."user" u ON u.email = p.recipient AND u."emailVerified"
    JOIN public.allowed_emails a ON a.email = p.recipient
    WHERE p.enabled AND p.origin = p_origin
      AND NOT EXISTS (SELECT 1 FROM public.blocked_emails b WHERE b.email = p.recipient)
  )
$$;

CREATE FUNCTION app_email_access(p_email text, p_origin text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.blocked_emails WHERE email = p_email) THEN 'denied'
    WHEN public.app_is_email_invited(p_email) THEN 'member'
    WHEN public.app_registration_open(p_origin) THEN 'signup'
    ELSE 'denied' END
$$;

-- The Better Auth session insert follows the successful one-time-code check.
-- Enrolment and the one notification are committed with the session, even
-- under concurrent requests. An explicit block always wins over enrolment.
CREATE FUNCTION app_first_verified_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  address text;
  is_open boolean;
BEGIN
  SELECT email INTO address FROM public."user"
    WHERE id = NEW."userId" AND "emailVerified";
  IF address IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(address, 8830));
  IF EXISTS (SELECT 1 FROM public.blocked_emails WHERE email = address) THEN
    RAISE EXCEPTION 'Account unavailable';
  END IF;
  SELECT public.app_registration_open(origin) INTO is_open
    FROM public.registration_policy WHERE singleton FOR SHARE;
  IF is_open THEN
    INSERT INTO public.allowed_emails(email, created_by)
      VALUES (address, 'self-signup') ON CONFLICT DO NOTHING;
  ELSIF NOT public.app_is_email_invited(address) THEN
    -- Closing registration can race the application-level session hook.
    RAISE EXCEPTION 'Registration unavailable';
  END IF;
  INSERT INTO public.signup_notices(user_id, state)
    VALUES (NEW."userId", CASE WHEN is_open THEN 'pending' ELSE 'skip' END)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
-- Restoring historical sessions as the DB operator is not a new sign-in.
CREATE TRIGGER signup_after_verified_session AFTER INSERT ON "session"
  FOR EACH ROW WHEN (current_user = 'trippocket_app')
  EXECUTE FUNCTION app_first_verified_session();

-- Only the delivery worker can take an eligible, unblocked first-login
-- event. A crashed or ambiguous SMTP attempt stays visible to the operator
-- and is never replayed automatically (including after a backup restore).
CREATE FUNCTION app_take_signup_notice(p_origin text)
RETURNS TABLE (notice_id uuid, address text, recipient text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH candidate AS (
    SELECT n.user_id, u.email, p.recipient
    FROM public.signup_notices n
    JOIN public."user" u ON u.id = n.user_id AND u."emailVerified"
    JOIN public.allowed_emails a ON a.email = u.email
    JOIN public.registration_policy p ON p.origin = p_origin
    WHERE n.state = 'pending' AND n.next_attempt <= now()
      AND public.app_registration_open(p_origin)
      AND u.email <> p.recipient
      AND NOT EXISTS (SELECT 1 FROM public.blocked_emails b WHERE b.email = u.email)
    ORDER BY n.next_attempt LIMIT 1 FOR UPDATE OF n SKIP LOCKED
  )
  UPDATE public.signup_notices n SET state = 'sending', attempts = n.attempts + 1
    FROM candidate c WHERE n.user_id = c.user_id
    RETURNING n.notice_id, c.email, c.recipient
$$;

CREATE FUNCTION app_finish_signup_notice(p_id uuid, p_result text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.signup_notices SET
    state = CASE WHEN p_result = 'sent' THEN 'sent'
                 WHEN p_result = 'retry' AND attempts < 3 THEN 'pending'
                 ELSE 'failed' END,
    next_attempt = now() + make_interval(mins => attempts * 2)
  WHERE notice_id = p_id AND state = 'sending'
$$;

REVOKE ALL ON registration_policy, blocked_emails, signup_notices FROM PUBLIC, trippocket_app;
REVOKE ALL ON FUNCTION app_first_verified_session(), app_registration_open(text),
  app_email_access(text,text), app_take_signup_notice(text), app_finish_signup_notice(uuid,text)
  FROM PUBLIC, trippocket_app;
GRANT EXECUTE ON FUNCTION app_registration_open(text), app_email_access(text,text),
  app_take_signup_notice(text), app_finish_signup_notice(uuid,text) TO trippocket_app;
