-- Better Auth core tables for better-auth 1.7.x (Kysely adapter, PostgreSQL).
-- Column names are quoted camelCase because Better Auth addresses them that way.
-- These tables are intentionally owned by the migration role. The runtime role
-- receives explicit CRUD grants in 004_runtime_grants.sql and has no DDL rights.

CREATE TABLE "user" (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL,
  "emailVerified" boolean NOT NULL DEFAULT false,
  image         text,
  "createdAt"   timestamptz NOT NULL DEFAULT now(),
  "updatedAt"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_email_unique UNIQUE (email),
  CONSTRAINT user_email_normalized CHECK (email = lower(btrim(email)))
);

CREATE TABLE "session" (
  id            text PRIMARY KEY,
  "expiresAt"   timestamptz NOT NULL,
  token         text NOT NULL,
  "createdAt"   timestamptz NOT NULL DEFAULT now(),
  "updatedAt"   timestamptz NOT NULL DEFAULT now(),
  "ipAddress"   text,
  "userAgent"   text,
  "userId"      text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  CONSTRAINT session_token_unique UNIQUE (token)
);

CREATE INDEX session_user_id_idx ON "session" ("userId");
CREATE INDEX session_expires_at_idx ON "session" ("expiresAt");

CREATE TABLE account (
  id                      text PRIMARY KEY,
  "accountId"             text NOT NULL,
  "providerId"            text NOT NULL,
  "userId"                text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken"           text,
  "refreshToken"          text,
  "idToken"               text,
  "accessTokenExpiresAt"  timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope                   text,
  password                text,
  "createdAt"             timestamptz NOT NULL DEFAULT now(),
  "updatedAt"             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_provider_account_unique UNIQUE ("providerId", "accountId")
);

CREATE INDEX account_user_id_idx ON account ("userId");

CREATE TABLE verification (
  id          text PRIMARY KEY,
  identifier  text NOT NULL,
  value       text NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX verification_identifier_idx ON verification (identifier);
CREATE INDEX verification_expires_at_idx ON verification ("expiresAt");

-- Used by Better Auth's built-in HTTP rate limiter when
-- rateLimit.storage === "database". Our OTP endpoints use dedicated tables.
CREATE TABLE "rateLimit" (
  id            text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  key           text NOT NULL,
  count         integer NOT NULL,
  "lastRequest" bigint NOT NULL DEFAULT 0,
  CONSTRAINT rate_limit_key_unique UNIQUE (key)
);
