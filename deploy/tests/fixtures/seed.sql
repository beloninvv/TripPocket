-- Deterministic deploy-test data. Runs as the PostgreSQL superuser so it can
-- seed every table regardless of RLS; the backup and restore path then proves
-- that a BYPASSRLS backup role and a superuser restore preserve all rows.
--
-- The marker "deploy-test-marker" is searched for in the raw encrypted restic
-- repository to prove the dump is not stored in plaintext.

INSERT INTO "user" (id, name, email, "emailVerified")
VALUES ('owner-deploy-test', 'Deploy Test', 'deploy-test@trippocket.test', true);

INSERT INTO "session" (id, "expiresAt", token, "userId", "ipAddress", "userAgent")
VALUES ('session-deploy-test', now() + interval '1 day', 'token-deploy-test',
        'owner-deploy-test', '203.0.113.1', 'deploy-test');

INSERT INTO account (id, "accountId", "providerId", "userId")
VALUES ('account-deploy-test', 'deploy-test@trippocket.test', 'email',
        'owner-deploy-test');

INSERT INTO verification (id, identifier, value, "expiresAt")
VALUES ('verification-deploy-test', 'deploy-test@trippocket.test', '123456',
        now() + interval '10 minutes');

INSERT INTO "rateLimit" (id, key, count)
VALUES ('rate-deploy-test', 'deploy-test', 1);

INSERT INTO allowed_emails (email, created_by, note)
VALUES ('deploy-test@trippocket.test', 'deploy-test', 'deploy-test');

INSERT INTO registration_policy (recipient, origin, enabled)
VALUES ('deploy-test@trippocket.test', 'https://app.trippocket.test', true);
INSERT INTO signup_notices (user_id, state) VALUES ('owner-deploy-test', 'pending');
INSERT INTO blocked_emails(email) VALUES ('blocked@trippocket.test');

INSERT INTO otp_send_events (email, ip)
VALUES ('deploy-test@trippocket.test', '203.0.113.1');

INSERT INTO otp_verify_events (email, ip, success)
VALUES ('deploy-test@trippocket.test', '203.0.113.1', true);

INSERT INTO spheres (owner_id, id, name)
VALUES ('owner-deploy-test', 'sphere-deploy-test', 'Deploy Test Sphere');

INSERT INTO categories (owner_id, id, name, sphere_id)
VALUES ('owner-deploy-test', 'category-deploy-test', 'Deploy Test Category',
        'sphere-deploy-test');

INSERT INTO trips (owner_id, id, name, created_at, base_currency)
VALUES ('owner-deploy-test', 'trip-deploy-test', 'Deploy Test Trip', 1, 'RUB');

INSERT INTO transactions (
  owner_id, id, type, amount, currency, category_id, sphere_id, trip_id,
  note, spent_at, created_at
) VALUES (
  'owner-deploy-test', 'transaction-deploy-test', 'expense', 12.34, 'RUB',
  'category-deploy-test', 'sphere-deploy-test', 'trip-deploy-test',
  'deploy-test-marker', 1, 1
);

INSERT INTO templates (owner_id, id, name, category_id)
VALUES ('owner-deploy-test', 'template-deploy-test', 'Deploy Test Template',
        'category-deploy-test');

INSERT INTO rates (owner_id, base, currency, rate, updated_at)
VALUES ('owner-deploy-test', 'RUB', 'USD', 0.011, 1);

INSERT INTO funds (owner_id, id, name, created_at)
VALUES ('owner-deploy-test', 'fund-deploy-test', 'Deploy Test Fund', 1);

INSERT INTO fund_entries (owner_id, id, fund_id, type, amount, spent_at, created_at)
VALUES ('owner-deploy-test', 'fund-entry-deploy-test', 'fund-deploy-test',
        'deposit', 5, 1, 1);

INSERT INTO settings (owner_id, key, value)
VALUES ('owner-deploy-test', 'homeCurrency', 'RUB');

INSERT INTO sync_state (owner_id, next_cursor)
VALUES ('owner-deploy-test', 1);

INSERT INTO sync_records (owner_id, entity, record_key, version, data)
VALUES ('owner-deploy-test', 'spheres', 'sphere-deploy-test', 1,
        '{"name":"Deploy Test Sphere"}'::jsonb);

INSERT INTO sync_journal (owner_id, seq, entity, record_key, version, kind, data)
VALUES ('owner-deploy-test', 1, 'spheres', 'sphere-deploy-test', 1, 'put',
        '{"name":"Deploy Test Sphere"}'::jsonb);

INSERT INTO sync_operations (owner_id, operation_id, fingerprint, result)
VALUES ('owner-deploy-test', 'op-deploy-test', repeat('a', 64), '{}'::jsonb);
