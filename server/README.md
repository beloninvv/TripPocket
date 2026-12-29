# TripPocket API

This Fastify service handles email sign-in, sessions, product metrics and
offline sync for the [TripPocket PWA](../docs/pwa.md). The web client is
built from the repository root and served separately. It sends wallet
changes through owner-scoped push and pull endpoints. Expo Go keeps its
own SQLite wallet until the user [imports an export](../README.md#перенос-из-expo-go).

The [deployment guide](../docs/pilot-https.md) covers production.
[Local integration tests](#commands) require a disposable PostgreSQL database.
Check the [migration list](#database-model) and [registration policy](#registration)
before updating an existing installation.

## What is implemented

- Email OTP sign-in (8 digits, 5 minutes, 5 attempts, single use). New
  installations accept invitations only. An operator can enable registration
  on one production HTTPS origin after signing in with a verified address.
- Server-side sessions with `HttpOnly`, host-only, `SameSite=Lax` cookies and
  `Secure` cookies when `PUBLIC_ORIGIN` is HTTPS. Cookie-cache sessions are
  disabled, so revocation is immediate.
- Custom OTP request/verify endpoints that enforce Cloudflare Turnstile,
  membership and registration policy, persistent limits and generic public responses.
- Bounded in-process admission control in front of Turnstile, SMTP and database
  work: per-client and global fixed windows, plus a cap on concurrent expensive
  authentication requests.
- Better Auth's HTTP surface is deny-by-default. Only a read-only
  `GET /api/auth/get-session` compatibility route is mounted; all other
  `/api/auth/*` paths return `404`.
- Session listing, single-session revocation, revoke-others and sign-out.
  Sign-out reports a retryable failure when the database cannot revoke the
  server session; it never claims success in that case.
- Admin-only CLI for membership, registration, product reports and bounded
  authentication-state pruning.
  There is no public admin endpoint.
- PostgreSQL migrations for Better Auth plus the TripPocket business schema
  (spheres, categories, trips, transactions, templates, rates, funds,
  fund entries and settings).
- Server-side offline-first sync for all nine entities:
  - `POST /api/sync/push` — atomic, idempotent, CAS-versioned batches.
  - `GET /api/sync/pull` — owner-scoped, commit-ordered cursor pages with
    tombstones.
  - Every push/pull is atomically bound to the authenticated owner through the
    `X-TripPocket-Owner` assertion header, including bootstrap pulls.
  - Durable idempotency keyed by `(owner, operationId)` with a canonical
    payload fingerprint; a lost response can be retried without duplicating a
    row or version.
  - Per-owner commit-ordered journals, explicit dependency conflicts instead
    of invisible cascades, and exact decimal/timestamp preservation.
- Separate migration and runtime database roles. Business and sync metadata
  tables use forced row-level security and composite owner keys so
  deterministic app IDs may repeat for different owners without allowing
  cross-owner references.
- Bounded in-process sync admission control, request limits, fail-closed
  environment validation, redacted structured logs, readiness checks and
  graceful shutdown.

## Requirements

- Use the Node.js version in [`.nvmrc`](../.nvmrc) for local API and PWA
  development. Run `bash scripts/ci.sh` from the repository root to reproduce
  [CI in Docker](../README.md#полная-проверка-перед-отправкой). The [API image](Dockerfile) and
  [Compose deployment](../deploy/compose.yaml) default to Node.js 22.23.5.
- PostgreSQL 15 or newer (the schema uses column-list `ON DELETE SET NULL`).
- Docker (for the local disposable PostgreSQL instance).
- A Cloudflare Turnstile widget whose action is `trippocket-otp`.
- An SMTP relay for real email delivery.

## Quick start

```sh
cd server
cp -n .env.example .env
```

Fill `.env` with real values. At minimum:

- `PUBLIC_ORIGIN` must be the exact browser origin, for example
  `https://trippocket.example`. Do not include a trailing slash.
- `DATABASE_URL` and `MIGRATION_DATABASE_URL` must use different roles.
- `BETTER_AUTH_SECRET` must be a long random value, for example
  `openssl rand -hex 48`.
- `SMTP_*` must point at a working relay.
- `TURNSTILE_*` must match the real widget and hostname.

The local Compose database is disposable and bound to loopback only:

```sh
docker compose up -d
npm ci
npm run db:migrate
npm run admin -- invite add friend@example.com
npm run dev
```

Migrations assume both database roles already exist. The Compose init script
creates `trippocket_migrator` and `trippocket_app`, the `trippocket`
development database and the disposable `trippocket_test` integration
database; on an external PostgreSQL server, create the runtime role and the
migration role before running `npm run db:migrate`. The migration role owns the
schema. The initial runtime grants are in `004_runtime_grants.sql`.
Apply the later migrations too, including the grants for sync and registration.

For local mail, run Mailpit or MailHog and set `SMTP_HOST=127.0.0.1`,
`SMTP_PORT=1025`, `SMTP_SECURE=false`, `SMTP_REQUIRE_TLS=false`, and leave
`SMTP_USER`/`SMTP_PASS` empty.

If another local service already uses port `55432`, set
`TRIPPOCKET_DB_PORT=55433` (or another free port) in `.env`, update the
`DATABASE_URL`/`MIGRATION_DATABASE_URL` ports, and recreate the container.

**Deleting the Compose volume destroys every database on it**, including
any manual phone wallet sharing this instance. Use the commands below
only for an isolated, disposable installation. To add a missing test
database to an existing volume, skip this block and follow the next one.

```sh
docker compose down -v
docker compose up -d
npm run db:migrate
```

If the volume predates `trippocket_test`, create the test database without
destroying existing data:

```sh
docker compose exec postgres createdb -U postgres -O trippocket_migrator trippocket_test
docker compose exec postgres psql -U postgres -d trippocket_test -c \
  "REVOKE ALL ON DATABASE trippocket_test FROM PUBLIC; GRANT CONNECT ON DATABASE trippocket_test TO trippocket_migrator, trippocket_app;"
```

Integration tests only accept the exact database name `trippocket_test`.
When the test URLs are absent, `npm run test:integration` derives them from
`DATABASE_URL` and `MIGRATION_DATABASE_URL` with that database name.
The persistent `trippocket_test_phone` and `trippocket_test_passkey` databases
are reserved for the manual phone harness on loopback.

## Environment

| Variable | Purpose |
| --- | --- |
| `PUBLIC_ORIGIN` | Exact public browser origin. Production requires HTTPS and a non-loopback host. |
| `DATABASE_URL` | Runtime role connection string. Must not be a superuser or table owner. |
| `MIGRATION_DATABASE_URL` | Migration/admin role connection string. Must differ from the runtime role in production. |
| `ADMIN_DATABASE_URL` | Optional admin CLI connection string. Defaults to the migration URL. |
| `BETTER_AUTH_SECRET` | Better Auth secret and OTP HMAC key. |
| `SMTP_*` | SMTP relay and sender identity. |
| `TURNSTILE_*` | Turnstile site key, secret, expected hostname and action. |
| `TRUSTED_PROXY_CIDRS` | Comma-separated proxy IPs/CIDRs. Empty means trust no proxy. |
| `AUTH_TEST_MODE` | Only allowed with `NODE_ENV=test`. Never use in production. |
| `OTP_*` | Cooldown and send/verify windows. Defaults: 60 s cooldown, 5/email/hour, 20/IP/hour, 200/day globally, 5 verify requests per email per 15 minutes (plus Better Auth's per-code limit), and a 250 ms minimum response time. |
| `OTP_HTTP_*` | Early in-process admission control: 30 requests/IP/60 s window, 300 globally, 16 concurrent expensive auth requests and at most 4096 tracked IPv6 /64 or IPv4 keys per process. |
| `SYNC_HTTP_*` | Early in-process sync admission control, keyed by the authenticated owner: 120 requests/owner/60 s, 600 globally, 2 concurrent requests per owner, 16 globally and at most 4096 tracked owners per process. |
| `TRIPPOCKET_DB_PORT` | Local Compose host port. Defaults to `55432`. |

Production validation rejects, among other things:

- HTTP or loopback origins.
- Placeholder auth/Turnstile secrets.
- Missing SMTP or Turnstile configuration.
- Wildcard trusted proxies such as `0.0.0.0/0` or `*`.
- A public bind without `ALLOW_PUBLIC_BIND=true`.
- The `postgres` role as the runtime role.
- The same role for runtime and migration/admin in production.
- Remote databases without `DATABASE_SSL_MODE=verify-full`.
- Debug/trace logging.

## Endpoints

Every mutation requires `Origin: <PUBLIC_ORIGIN>` and, when present, a
same-origin `Sec-Fetch-Site` value.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/healthz` | Liveness only. |
| `GET` | `/readyz` | Database, role, schema and RLS readiness. |
| `GET` | `/api/auth-config` | Public `siteKey`, `action` and booleans `challengeRequired`, `testEnvironment`, `registrationOpen`. Never returns the operator address or widget secret. Production always requires Turnstile. |
| `POST` | `/api/otp/request` | Body `{ "email": "...", "turnstileToken": "..." }`. Always returns `202 { "status": "accepted" }` for valid submissions. |
| `POST` | `/api/otp/verify` | Body `{ "email": "...", "otp": "12345678" }`. Returns `200 { "user": ... }` and sets the session cookie, or a generic `401`. |
| `GET` | `/api/me` | Current user and session metadata. |
| `GET` | `/api/auth/get-session` | Read-only compatibility shape, or `null`. |
| `GET` | `/api/sessions` | Active sessions for the current user. |
| `POST` | `/api/sessions/revoke` | Body `{ "sessionId": "..." }`. The current session must use sign-out instead. |
| `POST` | `/api/sessions/revoke-others` | Revokes every session except the current one. |
| `POST` | `/api/sign-out` | Deletes the current session and clears the cookie. A missing session is idempotent `204`; a failed revocation returns `503 { "error": "SIGN_OUT_UNAVAILABLE" }` with `Retry-After` and leaves the cookie intact. |

When `registrationOpen` is true the login page discloses the one-time message
to the operator before enabling the request button. It includes
`"signupNotice":"email-v1"` on **both** OTP calls. A new applicant using an
old login page cannot enroll until it reloads. This flag handles old clients.
Server-side authorization still depends on policy, CAPTCHA and the email code.

Session revoke, revoke-others and sign-out accept an optional
`X-TripPocket-Owner` header. When present it must match the session's owner;
otherwise the request returns `409 { "error": "ACCOUNT_MISMATCH" }` before any
session is touched. This closes a time-of-check/time-of-use gap when a browser
tab still belongs to a previous account.
| `POST` | `/api/sync/push` | Authenticated atomic batch of 1–100 put/delete operations. Request body limit 512 KiB. Returns stored results and the owner's cursor. |
| `GET` | `/api/sync/pull` | Authenticated cursor page of this owner's committed changes. Query `cursor` (decimal string, default `0`) and `limit` (1–500, default `100`). |

Both sync endpoints require a session cookie and the
`X-TripPocket-Owner: <user id>` header that binds the request to the client
account file it came from. The header is an assertion only: the server compares
it with the authenticated `session.user.id` before admission, operation parsing or
any journal read. A missing/empty header is `400 INVALID_REQUEST`; a mismatch is
`409 { "error": "ACCOUNT_CHANGED" }` and never returns another owner's rows or
changes. This prevents a tab whose session switched from A to B from continuing
A's push/pull/bootstrap. `POST /api/sync/push` also requires the normal CSRF
`Origin` check; `GET /api/sync/pull` is a safe method and needs no `Origin`.

## Sync protocol

The server is the durable ordering authority. The app remains offline-first:
it may read and write local SQLite immediately, then push queued operations and
pull changes. Ownership is always taken from the authenticated server session;
`owner_id` and `user_id` are never accepted from the wire. The required
`X-TripPocket-Owner` header only asserts which account file the client believes
it is using: a value that differs from the session is rejected with
`409 ACCOUNT_CHANGED` before any sync work, and the session still determines the
only rows that could ever be touched or returned.

### Identity and keys

Each operation names one record with `(entity, key)`. The wire `key` is always
a string:

| Entity | Key | Versioned row |
| --- | --- | --- |
| `spheres` | app id | `(owner_id, id)` |
| `categories` | app id | `(owner_id, id)` |
| `trips` | app id | `(owner_id, id)` |
| `transactions` | app id | `(owner_id, id)` |
| `templates` | app id | `(owner_id, id)` |
| `rates` | `BASE:CURRENCY`, for example `USD:EUR` | `(owner_id, base, currency)` |
| `funds` | app id | `(owner_id, id)` |
| `fund_entries` | app id | `(owner_id, id)` |
| `settings` | setting key | `(owner_id, key)` |

`BASE` and `CURRENCY` are exactly three uppercase letters. The composite key
avoids the collision a bare concatenation would create. App ids are 1–255
characters and may contain any character except NUL, including `:`, so a
`rates` key is never ambiguous with an id-keyed entity.

`data` never contains `id`, `owner_id`, `user_id`, sync cursors, queue state or
any other ownership/internal field. Entity schemas are strict: an unknown or
forged field rejects the whole request. The default IDs shipped by the app
(`default_food`, `sphere_travel`, …) may repeat per owner because all
constraints include `owner_id`.

### Values

- **Decimals** (`amount`, rate, limits, budgets) are JSON strings in plain
  decimal form: optional `-`, no exponent, no leading zeros except `0`, at most
  30 integer digits and 324 fractional digits (string length at most 360).
  They are written to PostgreSQL `numeric` unchanged. The server never rounds
  or recalculates `amount_home`, `rate_home`, `amount_base` or `rate_used`, and
  it preserves null versus `0`. The wider fractional bound accepts values such
  as `0.0000012345678901234567` that are valid JavaScript numbers but would
  lose precision if forced through an 18-digit bound.
- **Timestamps** (`start_date`, `end_date`, `spent_at`, `created_at`,
  `updated_at`, `target_date`) are Unix epoch milliseconds as safe-integer JSON
  numbers. The database stores them as `bigint`.
- **Flags** (`is_default`, `one_time`, `manual`) are JSON booleans on output.
  Input also accepts the legacy `0`/`1` integers and normalizes them.
- **Currencies** are three uppercase ISO 4217 letters.
- **Versions and cursors** are always decimal strings. They are int64 values
  and must not be coerced to JavaScript numbers.

Put payloads:

| Entity | Fields in `data` |
| --- | --- |
| `spheres` | `name`, `icon`, `monthly_limit`, `daily_limit`, `is_default`, `sort_order` |
| `categories` | `name`, `icon`, `is_default`, `sort_order`, `kind` (`expense`/`income`), `sphere_id` |
| `trips` | `name`, `base_currency`, `budget`, `start_date`, `end_date`, `created_at` |
| `transactions` | `type` (`expense`/`income`), `amount`, `currency`, `amount_home`, `rate_home`, `amount_base`, `rate_used`, `category_id`, `sphere_id`, `trip_id`, `note`, `one_time`, `spent_at`, `created_at`, optional `payment_method` (`card`/`cash`/null; expenses only) |
| `templates` | `name`, `amount`, `currency`, `category_id`, `note`, `sort_order` |
| `rates` | `rate`, `updated_at`, `manual` |
| `funds` | `name`, `currency`, `budget`, `goal`, `target_date`, `created_at`, optional `is_archived` (boolean) |
| `fund_entries` | `fund_id`, `type` (`deposit`/`expense`), `amount`, `source` (`me`/`my_parents`/`partner_parents`/null), `note`, `spent_at`, `created_at`, optional `personal_amount`, `is_return`, `rate_home`, `home_currency` |
| `settings` | `{ "value": "<string>" }` |

Apply `012_pilot_usage.sql` with the matching restore image and backup grants
before updating the PWA. The private pilot counts participants including the
owner. The synthetic health-check identity is excluded. Usage is disclosed
before login. The new client has no user toggle or mutable consent endpoint.
`POST /api/metrics/start` accepts only an empty object and returns an
owner-bound delivery generation. `POST /api/metrics/events` accepts up to 50
strictly typed actions with random delivery IDs per request. An accepted
manual entry creates its day exactly once. Legacy read-only enrollment and
pending daily uploads remain compatible. The legacy database field
`consent_id` is an opaque generation, not evidence of consent.

The admin CLI renders an aggregate HTML report via
`npm --silent run admin -- metrics report`. Redirect it outside all web roots.
`npm run admin -- metrics erase <email>` removes the history and persists
an operator exclusion. Raw events, enrollment and days are excluded from
wallet dumps. Check the daily prune job for a full batch or backlog.
See the [operator guide](../docs/personal-pilot.md) for calculation rules,
limits of privacy, roll-out and restore instructions.

Apply `010_fund_archive.sql` and update the API before publishing clients
that archive funds. An omitted `is_archived` flag means active, including on
restore. The client omits the flag for active funds to keep legacy payloads
unchanged. Protected accounts keep this flag in the encrypted fund payload.
Archiving only updates the fund. Its entries remain available for reports,
backup imports and offline synchronization.

Apply `009_transaction_payment_method.sql` and update the API before publishing
clients that send `payment_method`. Older transaction payloads remain valid,
and missing/null payment methods stay unknown. Income cannot have a payment
method. This field records how an ordinary expense was paid; it introduces no
balances and does not apply to funds or fund entries. Put payloads replace the
whole record, so a legacy put without this field clears a previously stored
method to unknown. Existing operation fingerprints and encrypted history stay
unchanged.

Apply `008_fund_entry_personal.sql` and update the API before publishing clients
that write the new fund fields. Older records remain valid. Purchases can carry
a personal amount from zero through the full amount. Returns are expenses with
`is_return` set, source `me` and no personal amount. The conversion rate and
home currency are stored as a pair. Journal rows are derived on the client.
Update older clients before editing or syncing these records.

Allowed settings keys and values are the real account/UI settings only:
`language` (`ru`/`en`), `base_currency` (ISO code), `active_trip_id` (id or
empty), `last_currency` (ISO code), `last_sphere` (id or empty),
`last_category` (id or empty), `last_in_trip` (`0`/`1`) and `theme`
(`system`/`light`/`dark`). Session tokens, credentials, cursors and internal
state are absent from the allowlist and are rejected.

### Push

```http
POST /api/sync/push
Content-Type: application/json
Origin: https://trippocket.example
Cookie: <session>
```

```json
{
  "operations": [
    {
      "operationId": "device-a:1712345678901:0",
      "entity": "spheres",
      "key": "sphere_travel",
      "kind": "put",
      "baseVersion": "0",
      "data": {
        "name": "Travel",
        "icon": "airplane-outline",
        "monthly_limit": null,
        "daily_limit": "2000",
        "is_default": true,
        "sort_order": 0
      }
    }
  ]
}
```

```json
{
  "results": [
    {
      "operationId": "device-a:1712345678901:0",
      "entity": "spheres",
      "key": "sphere_travel",
      "kind": "put",
      "version": "1",
      "replayed": false
    }
  ],
  "cursor": "1"
}
```

Semantics:

- `operations` contains 1–100 entries and the body is limited to 512 KiB on
  this route only. The process-wide 16 KiB limit still applies elsewhere.
- Operations are applied in array order inside one transaction. A batch is
  all-or-nothing: any new operation that fails validation, CAS, a dependency
  check or a database constraint rolls the whole transaction back and publishes
  no version, journal row, cursor or idempotency record.
- `baseVersion` is the version the client believes it is editing. `"0"` means
  “I have never seen this record”; it is valid only when the owner has no
  current row. Every update and delete must send the current version. On a
  mismatch the server returns `409 SYNC_CONFLICT` with the owner's safe current
  state:
  ```json
  {
    "error": "SYNC_CONFLICT",
    "operationId": "device-a:...",
    "entity": "spheres",
    "key": "sphere_travel",
    "currentVersion": "2",
    "deleted": false,
    "data": { "...": "current record" }
  }
  ```
  There is no phone-clock last-write-wins. The client decides whether to retry
  from `currentVersion` after merging. A tombstone reports `deleted: true` and
  `data: null`; recreating a deleted record is an explicit put with the
  tombstone's version as `baseVersion`.
- `put` replaces the complete record. `delete` must omit `data`; it advances
  the record to the next version and stores a tombstone (`deleted: true`,
  `data: null`). A delete requires the current version, including the tombstone
  version when the row is already deleted. `baseVersion: "0"` is valid only for
  a create; a delete of a record this owner has never seen is a
  `409 SYNC_CONFLICT` with `currentVersion: "0"`, `deleted: false` and
  `data: null`, and the client should drop its local row. This prevents a
  blind delete from silently creating a tombstone for an id the client has not
  pulled yet.
- `operationId` is durable idempotency, scoped to the owner and kept after
  success. Retrying the exact same semantic operation (same entity, key, kind,
  `baseVersion` and normalized data) returns the stored result with
  `replayed: true`, without a new version or journal entry. Reusing an
  `operationId` with a different payload returns `409 IDEMPOTENCY_CONFLICT`.
  Duplicate `operationId` values inside one batch return
  `400 DUPLICATE_OPERATION_ID`. This makes a lost success response safe to
  retry. Generate a **new** `operationId` whenever the payload or
  `baseVersion` changes; reusing an old id for different semantics is a
  conflict, not a retry.
- Parent references must exist for the same owner. Deleting a `sphere` that
  still has categories or transactions, a `category` that still has
  transactions or templates, a `trip` that still has transactions, or a `fund`
  that still has entries returns `409 DEPENDENCY_CONFLICT`. The child
  deletes/updates may precede the parent in the same batch, because operations
  are applied in order. The server never hides a cascade or a silent
  `SET NULL` behind a parent delete.
- The returned `cursor` is the owner's last committed journal sequence after
  the batch. It is unchanged for an all-replay batch.

### Pull

```http
GET /api/sync/pull?cursor=0&limit=100
Cookie: <session>
```

```json
{
  "changes": [
    {
      "cursor": "1",
      "entity": "spheres",
      "key": "sphere_travel",
      "kind": "put",
      "version": "1",
      "data": { "...": "record" }
    }
  ],
  "nextCursor": "1",
  "hasMore": false
}
```

- `cursor` is the last journal position the client has applied; omit it or send
  `0` for a full rebuild. It is a decimal string, never a JSON number.
- Changes are strictly ordered by the owner's commit sequence. `limit` is 1–500
  (default 100). `nextCursor` is the last returned `cursor` (or the request
  cursor when the page is empty). `hasMore` says whether another page exists.
- A delete change has `kind: "delete"` and `data: null`; it carries the
  tombstone `version`. A put change carries the full record.
- Apply changes in order and persist `nextCursor` only after the page has been
  applied. A client may always restart from `0`; the pilot journal is retained.

### Ordering and atomicity guarantees

`sync_state` has one row per owner. A push locks that row with `SELECT … FOR
UPDATE` for its entire transaction, allocates journal sequences locally and
updates `next_cursor` just before commit. Therefore journal sequence order is
commit order, and a concurrent pull cannot observe a later sequence while an
earlier push is still uncommitted. A pull is a single-snapshot `seq > cursor`
query with `LIMIT limit + 1`; committed journal rows are contiguous, so pages
cannot skip or duplicate a change. A rolled-back batch publishes nothing.

### Sync error codes

| Status | `error` | Meaning |
| --- | --- | --- |
| `400` | `INVALID_REQUEST` | Malformed body/query, unknown field, invalid entity value, bad decimal/timestamp/key, or more than 100 operations. |
| `400` | `DUPLICATE_OPERATION_ID` | The same `operationId` appears twice in one batch. |
| `401` | `UNAUTHORIZED` | Missing/expired session. |
| `403` | `FORBIDDEN_ORIGIN` | Missing or wrong `Origin` on push. |
| `409` | `SYNC_CONFLICT` | Stale `baseVersion`; body includes the owner's current version, tombstone flag and data. |
| `409` | `IDEMPOTENCY_CONFLICT` | `operationId` reused with a different semantic payload. |
| `409` | `DEPENDENCY_CONFLICT` | A referenced parent is missing/foreign, or a parent delete still has children. |
| `413` | `PAYLOAD_TOO_LARGE` | Push body exceeds 512 KiB. |
| `429` | `RATE_LIMITED` | Per-owner or global sync window exhausted; see `Retry-After`. |
| `503` | `SYNC_BUSY` | Concurrent sync work limit reached; see `Retry-After`. |

## Early abuse protection

`/api/otp/request` and `/api/otp/verify` pass through an in-process admission
guard before body parsing, Turnstile, SMTP or database calls:

- A fixed per-client window keyed by the resolved client address. IPv6 clients
  are grouped by `/64` subnet; IPv4 addresses are keyed individually.
- A fixed global window across all clients.
- A bound on concurrent requests doing expensive authentication work. Excess
  work returns `503 AUTH_BUSY` with `Retry-After`; window violations return
  `429 RATE_LIMITED` with `Retry-After`.

The tracked-key map is capped; when it is full, stale windows are swept and new
keys fail closed instead of evicting active counters. Only the first rejection
per key/window is logged, so log volume stays bounded. The guard complements,
and does not replace, the PostgreSQL per-email and global delivery budgets.

## Security notes

- Invitation checks happen before an OTP is created, again immediately before
  an OTP is consumed, and on every authenticated request.
- The OTP is stored as an HMAC-SHA256 value; the plaintext code is only sent by
  email. Better Auth performs constant-time comparison and atomic single-use
  consumption.
- Send limits are enforced in PostgreSQL under a transaction-scoped advisory
  lock. The counters survive process restarts and are race-free across
  processes.
- Verification attempts are reserved atomically before the code is checked.
  Pending reservations and failures consume the per-email/per-IP brute-force
  budget; successful sign-ins do not.
- `X-Forwarded-For` and related headers are stripped from untrusted peers.
  `x-real-ip` is overwritten with Fastify's resolved client address. Only
  `TRUSTED_PROXY_CIDRS` may supply forwarded addresses.
- Better Auth's `auth.api` calls bypass its HTTP CSRF/rate-limit middleware, so
  this package implements those controls on its own routes.
- Email delivery is detached from the HTTP response. A slow or failing SMTP
  server cannot make an invited address measurably slower than an uninvited
  one, and delivery failures are logged without addresses, codes or
  credentials.
- The OTP endpoints delay the actual response write until
  `OTP_MIN_RESPONSE_MS` has elapsed. The wait happens before `reply.send()`;
  Fastify has already flushed the bytes if it runs in a `finally` block.
- Sign-out distinguishes "no session existed" from "revocation failed". Only a
  successful Better Auth revocation returns `204`; database errors and non-OK
  library responses return a retryable `503` without clearing the cookie.
- Logs contain request methods, paths, status codes, durations, database error
  classes and non-PII reasons. Email addresses, OTPs, session tokens, cookies
  and client IPs are not logged.

## Database model

- `001_auth.sql` creates Better Auth tables and the `rateLimit` table.
- `002_security.sql` creates `allowed_emails`, OTP send/verify event tables and
  the `SECURITY DEFINER` functions used by the runtime role.
- `003_business.sql` mirrors the Expo SQLite business schema. Amounts and rates
  use PostgreSQL `numeric` without scale so original values are preserved.
  App timestamps remain Unix epoch milliseconds in `bigint`.
- `004_runtime_grants.sql` grants the runtime role only DML on application
  tables plus execute on the allowlisted functions. The runtime role has no
  DDL rights and cannot read the invitation or OTP event tables directly.
- `005_retention.sql` adds a bounded, migration-role-owned
  `app_prune_auth_state()` function. It deletes only expired verification
  rows, expired sessions and OTP events older than the retention floor; the
  runtime role cannot execute it.
- `006_sync.sql` adds `sync_state` (one cursor row per owner), `sync_records`
  (current version and tombstone per record), `sync_journal` (append-only
  commit-ordered changes) and `sync_operations` (durable idempotency). All four
  use forced RLS and the same composite owner policy. The runtime role may
  insert and read journal/idempotency rows but cannot delete or rewrite them.
- `007_sync_protection.sql` prepares optional encrypted storage. Applying SQL
  alone leaves the current mode unchanged. After offline conversion, payloads
  live only in encrypted sync records and journal entries. Tenant-scoped
  edges enforce dependencies and a separate key file is required to start.
  The restore script runs `dist/cli/verify-sync.js` on protected snapshots.
  This read-only check validates the entire history, current payloads and
  relationships before declaring the restore successful. The readiness check
  alone does not read all wallets.
  See the [migration and recovery procedure](../docs/financial-encryption.md).
- `008_fund_entry_personal.sql` adds personal shares, returns and home currency
  conversion fields for fund operations.
- `009_transaction_payment_method.sql` preserves card and cash labels. Older
  transactions may have an unknown payment method.
- `010_fund_archive.sql` adds archiving without deleting entries or changing totals.
- `011_product_metrics.sql` introduces product metrics. `012_pilot_usage.sql`
  adds usage events and operator exclusions. Exclusions survive a wallet
  restore, while event history and the current collection generation do not.
  See [collection and retention](../docs/personal-pilot.md#статистика-приложения).
- `013_registration.sql` adds [registration controls](#registration) and
  first-sign-in notices. The policy and notice queue are omitted from backups.
- Business tables use composite primary keys and composite foreign keys that
  include `owner_id`, preventing cross-owner links while allowing IDs such as
  `sphere_travel` to repeat per owner.
- `withTenant()` sets `app.owner_id` with `set_config(..., true)` inside a short
  transaction. RLS policies read that setting, and it is cleared at
  commit/rollback.

The runtime role is checked at startup and in readiness for superuser,
`BYPASSRLS`, `CREATEDB`, `CREATEROLE`, table ownership and `CREATE` on the
`public` schema. Business tables are checked for `FORCE ROW LEVEL SECURITY`.

## Registration

Migration 013 defaults to invitation-only access. Apply it alongside the
matching API, backup image and grants. To open registration, sign in as the
invited operator first. Run the following in the deployment's `deploy/`
directory using the correct Compose project, exact HTTPS origin without a
trailing slash and one verified owner address on stdin.

```sh
./scripts/registration.sh status
./scripts/registration.sh open "$PUBLIC_ORIGIN" < /root/owner-email
./scripts/registration.sh status
# To pause new signups and queue processing
./scripts/registration.sh close
```

Activation pins the origin and recipient. The public config reports the
effective policy. The private test server lacks the required Turnstile and
SMTP delivery path and stays invite-only. New addresses use the same rolling
mail counters as members but stop at 3 per address per hour, 10 per IP per
hour and 50 combined sends in 24 hours, or lower configured limits. Members
retain the normal thresholds. These caps apply to codes, not delivery attempts
for operator notices.

The first successful verified session commits membership and a single durable
notification together. Repeated sign-ins never create a second notice. The
worker sends plain text with the new address, outside the login request.
Explicit SMTP 4xx responses are retried up to three total attempts with a
stable Message-ID. Ambiguous failures and interrupted deliveries require
operator review of `failed` and `sending` to avoid resending accepted email.
SMTP cannot guarantee exactly-once receipt. `invite remove` also blocks future
self-registration. `invite add` explicitly unblocks an address. Removing the
operator closes enrollment. The runtime cannot edit the policy directly.

Restore retains members and blocked addresses, with no registration policy
or notification queue. When re-enabled, existing members are marked as
already handled. The admin CLI can query counts without exposing addresses.

## Commands

```sh
npm run typecheck          # strict TypeScript check
npm test                   # unit tests, no database needed
npm run build              # compile to dist/
npm run test:integration   # PostgreSQL integration tests
npm run test:protected-restore # isolated Docker check, key rotation and pg_restore
npm run test:all           # unit + integration
npm run db:migrate         # apply migrations with the migration role
npm run admin -- invite list
npm run admin -- invite add friend@example.com --note "Friend"
npm run admin -- invite remove friend@example.com
npm run admin -- maintenance prune --batch 5000
npm run maintenance:prune  # same command with defaults
npm run dev                # tsx watch
npm start                  # run dist/index.js
```

`npm run test:integration` requires the disposable `trippocket_test`
database. It derives `TEST_DATABASE_URL` and
`TEST_MIGRATION_DATABASE_URL` from `.env`, or uses them when set. The runner
checks both URLs before launch. Each file checks them again before connecting,
migrating or truncating. Both must name exactly `trippocket_test` on the same host and
port (default 5432). Only `sslmode` is allowed as a query parameter.
It then truncates only that database
and exercises invitation checks, rate-limit races, RLS, composite foreign keys,
the complete OTP flow, concurrent code replay, CSRF, timing floors, early
admission blocking, sign-out failure handling, session revocation, foreign-owner
revocation denial and retention pruning.

The runner executes the integration files **one at a time** because the suites
migrate and truncate the same disposable database. At least one file must match.
Every file must report a complete summary with at least one passing test.
Failures, skips and todos (including entire suites) stop the run.
To test the runner without PostgreSQL, run
`node --test tests/release/integration-runner.test.mjs` from the repository root.

Run the client sync and browser suites separately after the integration command
finishes.
The sync suite additionally covers all nine entity roundtrips, owner isolation
with identical default IDs, forged ownership and cross-owner links, durable
idempotency and lost-response replay, atomic rollback, stale-version conflicts,
tombstone delete/retry/recreate, dependency rejection and child-first ordering,
concurrent pushes, paginated pulls without skipped cursors, exact
decimal/timestamp preservation, session/CSRF requirements and payload limits.

### Retention maintenance

`app_prune_auth_state()` keeps all configured active windows: OTP send and
verify event retentions are clamped to at least 24 hours, which covers the
global daily send window and the maximum verify window. Defaults are 7 days
per event table, no extra session grace and 5000 rows per table per run.

Run it periodically from cron or a systemd timer, for example daily at 03:15:

```cron
15 3 * * * cd /srv/trippocket/server && ENV_FILE=.env npm run maintenance:prune >> /var/log/trippocket-prune.log 2>&1
```

The command is idempotent and bounded per run; schedule it often enough that a
backlog can drain. It never deletes live verification challenges or unexpired
sessions, and it is not executable by the runtime role.

## Release verification

Run the [commands](#commands) on the revision to be released. Unit tests
cover sign-in, admission limits, sessions, privacy and sync validation.
Use a disposable database for integration tests covering isolation, RLS,
idempotency, conflicts, dependency checks and paginated pulls. Then run the
[client and browser scenarios](../docs/pwa.md#браузерные-проверки) on the
same disposable instance, one suite at a time. A passing build alone does
not verify real mail delivery, public TLS or a backup restore.

See [release checks](../docs/personal-pilot.md#выпуск-и-проверка) for the
test-to-production order and [release notes](../docs/agent-handoff.md#что-проверено)
for results tied to a specific build.

## Operational limitations

- `006_sync.sql` does **not** backfill business rows that already existed on
  the server. A device syncing for the first time only sees rows written
  through the sync protocol after this migration. If the deployment already
  holds data, add a deliberate, reviewed backfill before relying on pull to
  bootstrap a new device.
- The sync journal and idempotency tables are append-only and are not pruned in
  this stage. Storage grows with total change volume. Add a retention/pruning
  design only after deciding how to keep a safe full-rebuild window.
- Pushes for one owner serialize on the `sync_state` row. That is intentional
  for correct commit ordering, but it bounds a single owner's write throughput;
  revisit only with a measured need and a protocol-level ordering redesign.
- The sync admission guard is per process, like the OTP guard. Limits are a
  first line of defence, not a cross-instance quota. Multiple API instances
  each track their own owner/global windows.
- The client is responsible for conflict resolution. The server never uses a
  phone clock for last-write-wins; it returns its current version and data.
- A client must persist `nextCursor` only after applying a page. Restarting
  from `0` is supported, but the journal is not yet compacted, so that cost
  grows with change history.
- The OTP admission guard is per process. It is a first line of defence; the
  persistent PostgreSQL budgets remain the cross-process source of truth. At
  multiple API instances, each instance tracks its own client/global window.
- Retention is an explicit bounded command, not a built-in scheduler. Install
  the documented cron/systemd timer and monitor whether batches keep up.
- OTP send and verify decisions serialize on PostgreSQL advisory locks. This is
  intentional at low volume; revisit if throughput grows.
- Automated auth tests use a test mailer and simulated challenges. Verify
  SMTP, Turnstile, HTTPS and `Secure` cookies on the target deployment after
  changes to the login page, proxy or provider configuration.
- TLS termination is expected at a reverse proxy. Configure
  `TRUSTED_PROXY_CIDRS` correctly and preserve `Origin`/`Host` headers.
- No account deletion or automated bounce handling yet. JSON export exists in
  the PWA; encrypted backup/restore is implemented in `deploy/`, documented in
  [backup and recovery](../docs/backup-options.md).
- Session cookie expiry is not slid on every refresh; the cookie currently
  lasts 30 days from sign-in while the database session may refresh.
- The admin CLI prints invited addresses by design. Keep its shell access
  restricted.
