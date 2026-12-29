# Self-hosting TripPocket

For a converted database, follow the [financial encryption runbook](financial-encryption.md)
before startup and restore. The base Compose file alone does not provide the
wrapping key. Keep it separate from the restic repository and its credentials.

**Choose the matching deployment guide first.** The current production
service uses [Tailscale Funnel](pilot-https.md#условия-для-funnel). The
[private test environment](home-server-stage.md) has its own database, keys
and certificates. Neither needs a second public route.

This guide covers the alternative single-machine setup with a named
Cloudflare Tunnel on Linux (Ubuntu or Debian). Its proxy trust settings,
public TLS path and network diagram apply to that setup. For an existing
installation, check the selected edge and Compose project before running
deployment, backup or restore commands.

The package lives in [`deploy/`](../deploy). It does not change the mobile app,
the server source or the existing development setup.

> **Boundaries up front**
>
> * Encrypted backups are disaster recovery, **not** sync. Losing the server
>   stops cloud sync and new OTP logins; the installed PWA keeps working from
>   its local SQLite database and continues to queue changes.
> * The public edge is Cloudflare. There is no public admin route, no published
>   API/database port and no catch-all proxy.
> * A compromised host or a compromised Cloudflare account defeats this design.
>   Treat the VM, the `deploy/secrets/` directory and the restic repository
>   credentials as production secrets.
> * This guide documents a tested Linux/Docker path. It does not promise that
>   every laptop model, Windows edition or VM hypervisor works.

---

## 1. What runs

| Service | Purpose | Exposure |
| --- | --- | --- |
| `postgres` | PostgreSQL 16, TLS only | internal `db` network only |
| `db-setup`, `migrate`, `backup-grants` | one-shot role/schema bootstrap | none |
| `api` | Fastify sync/auth server, runtime role | internal `app` + `db` + outbound `egress` |
| `caddy` | same-origin edge, SPA, headers, `/api` proxy | `127.0.0.1:${CADDY_HTTP_PORT}` only |
| `cloudflared` | optional named tunnel | outbound only, `edge` network |
| `backup`, `prune`, `ops-check` | maintenance profiles | none |
| `restore-*` | guarded restore profile | none |

Networks are isolated: `app` and `db` are Docker-internal; only Caddy and
cloudflared share `edge`. The API trusts exactly one proxy address (Caddy), and
Caddy trusts exactly the cloudflared address. Loopback is **not** trusted, so a
local request cannot forge `CF-Connecting-IP`.

Runtime containers are non-root, read-only, drop all capabilities, set
`no-new-privileges`, and have memory/CPU/PID limits. No container mounts the
Docker socket.

---

## 2. Prerequisites

* A 64-bit Linux VM or host with Docker Engine and the Compose plugin **>= 2.30** (raw env-file support).
* At least 2 vCPU and 4 GB RAM for the full stack (PostgreSQL alone is capped
  at 1 GB; the host needs headroom for Docker and the OS).
* A domain whose DNS is managed by Cloudflare, with a hostname such as
  `trippocket.example.com`.
* A Cloudflare Turnstile widget and a transactional SMTP relay.
* `git`, `openssl`, `curl`, `restic` (only for manual repository inspection),
  and `flock` on the host.
* Node.js **>= 22.12** only if you build the web bundle on the server. Building
  it elsewhere and copying `dist-web-pilot/` avoids a Node dependency on the VM.

---

## 3. Layout and first-time setup

Place the repository at `/opt/trippocket` (the systemd units assume this path).
If you use another path, update the units in `deploy/systemd/`.

```bash
sudo install -d -o "$USER" -g "$USER" /opt/trippocket
git clone <your-repo-url> /opt/trippocket
cd /opt/trippocket
```

### 3.1 Build the web bundle

The server serves one explicit export directory. It never serves the repository
root, so `claude.md`, `.env`, imports and databases cannot leak.

```bash
npm ci
npm run build:web:pilot      # writes ./dist-web-pilot
```

`dist-web-pilot/` contains hashed assets, SQLite WASM, the service worker and a
separate `/login/` document. Caddy serves it read-only.

### 3.2 Fill operator settings

```bash
cd /opt/trippocket/deploy
cp .env.example .env
chmod 0600 .env
$EDITOR .env
```

Required operator fields:

| Variable | Meaning |
| --- | --- |
| `PUBLIC_ORIGIN` | Exact public HTTPS origin, e.g. `https://trippocket.example.com` |
| `PUBLIC_HOSTNAME` | Same host without scheme; must match `PUBLIC_ORIGIN` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` | Working relay; `SMTP_FROM` must be an address on your domain |
| `SMTP_USER`, `SMTP_PASS` | Both empty or both set |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Turnstile widget keys |
| `WEB_DIST_DIR` | Absolute path to the built export, or `../dist-web-pilot` |
| `RESTIC_REPOSITORY` | **Offsite** restic repository (see §7) |
| `CADDY_ACCESS_LOG` | Leave empty in production |

`PUBLIC_ORIGIN` must be HTTPS and non-loopback. The server refuses to start in
production if SMTP, Turnstile, role separation, TLS mode or public-bind settings
are incomplete. Do not weaken those checks.

### 3.3 Generate secrets and rendered env files

```bash
./scripts/generate-secrets.sh     # passwords, Better Auth secret, DB CA/cert, pg_hba
./scripts/render-env.sh           # runtime.env, migrator.env, backup.env, compose.env
```

`generate-secrets.sh` creates `deploy/secrets/` with mode `0700`. It preserves
existing files unless `--force` is given. It never prints secret values.
`render-env.sh` rejects `CHANGE_ME`/`example` placeholders so production
validation cannot be bypassed by accident.

Operator `.env` values are **literal single lines** after `KEY=`. Do not wrap
values in shell/dotenv quotes: quote characters, `$`, `#`, backslashes and spaces
in credentials are preserved as bytes, not evaluated. Multiline entries and
duplicate keys are rejected. Compose reads only generated `compose.env`, which
contains structural settings; each service env file uses `format: raw`.
Structural fields (paths, hostnames, image names) must not contain quoting or
interpolation characters. Never run Compose with `--env-file .env`.

Host secret sources stay operator-owned `0600` under `0700` directories.
`secret-init` copies only the required secret subset into consumer-specific
Linux named volumes with exact uid ownership (999 for PostgreSQL/backup,
10001 for API/migrator). It runs as a one-shot root job **without a network**;
application containers remain non-root. `tunnel-init` similarly prepares the
cloudflared files for uid 65532. The CA private key is not mounted into either
job. After changing generated secret files, refresh the materialized copies
before recreating consumers:

```bash
docker compose --env-file compose.env run --rm --no-deps secret-init
# After changing tunnel credentials/config:
docker compose --env-file compose.env --profile tunnel run --rm --no-deps tunnel-init
```

Verify the database certificate before starting:

```bash
./scripts/check-db-tls.sh
```

The generated certificate is valid for `DNS:postgres` and is signed by a private
CA. The CA private key stays in `secrets/ca/` and is **never** mounted into the
API or backup containers; only `ca.crt` is.

---

## 4. Cloudflare tunnel, DNS and Turnstile

### 4.1 Create the named tunnel

Run these on a trusted machine (or on the VM), not inside the stack:

```bash
cloudflared tunnel login
cloudflared tunnel create trippocket
cloudflared tunnel route dns trippocket trippocket.example.com
```

Copy the generated credentials JSON to the server and point to it from
`deploy/cloudflared/config.yml`:

```bash
cp -a cloudflared/config.yml.example deploy/cloudflared/config.yml
chmod 0600 deploy/cloudflared/config.yml
mkdir -p deploy/secrets/cloudflared
cp <tunnel-uuid>.json deploy/secrets/cloudflared/
chmod 0600 deploy/secrets/cloudflared/*.json
```

Edit the tunnel UUID, credentials filename and hostname in
`deploy/cloudflared/config.yml`. The ingress target is `http://caddy:8080`; TLS
is terminated by Cloudflare, and this leg is reachable only on the private
`edge` network. There is no catch-all rule.

Start the tunnel profile:

```bash
docker compose --env-file compose.env --profile tunnel up -d
```

Set `COMPOSE_PROFILES=tunnel` in `.env`, then run `render-env.sh` again;
Compose and systemd read the generated `compose.env`.

### 4.2 Turnstile

Create a Turnstile widget for `trippocket.example.com` with action
`trippocket-otp`, then put its site and secret keys in `.env`, re-run
`./scripts/render-env.sh`, and restart the API:

```bash
docker compose --env-file compose.env up -d --force-recreate api
```

The login document is served at `/login/` with `COOP/COEP: unsafe-none` so the
Turnstile iframe works, and its CSP allows only
`https://challenges.cloudflare.com`. The private app shell keeps
`require-corp` and `same-origin` for Expo SQLite/SharedArrayBuffer.

### 4.3 SMTP and DNS authentication

Point `SMTP_HOST` at your relay and set `SMTP_FROM` to an address on the public
domain. The server requires STARTTLS and a valid certificate by default.

Publish these DNS records with your mail provider's values:

* **SPF** on the domain, authorizing the relay, e.g. `v=spf1 include:... ~all`.
* **DKIM** selector records supplied by the relay.
* **DMARC**, starting at `p=none` with a reporting address, then tightening to
  `quarantine`/`reject` once reports are clean.

Test delivery with a real invitation address before relying on login. The
server exposes no public health or admin route beyond `/healthz`.

---

## 5. First start and verification

```bash
cd /opt/trippocket/deploy
docker compose --env-file compose.env up -d --build
docker compose --env-file compose.env ps
```

Ordering is enforced by Compose: `volume-init` fixes volume ownership, PostgreSQL
becomes healthy, `db-setup` creates the three roles, `migrate` applies reviewed
migrations as the migration role, `backup-grants` grants the read-only backup
role, then the API starts.

Check from the host:

```bash
curl -fsS http://127.0.0.1:8080/healthz
docker compose --env-file compose.env exec -T api node -e \
  "fetch('http://127.0.0.1:8787/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
```

`/healthz` is public through Caddy. `/readyz` stays internal because it exposes
database/role/schema details.

Registration starts in invitation-only mode. Admit the first user with the admin CLI, which runs
as the migration role:

```bash
./scripts/invite.sh add you@example.com --note owner
./scripts/invite.sh list
```

Then open the public HTTPS URL, sign in through `/login/`, and confirm sync
between two devices.

The [registration controls](../server/README.md#registration) can then admit
new addresses after Turnstile and email verification. Run the operator command
only against the intended Compose project. After a restore, registrations
start closed and existing members can still sign in. The registration policy
and notification queue are excluded from backups. The block list is retained.

---

## 6. Operations

### 6.1 Daily health

```bash
./scripts/ops-check.sh
```

It checks containers, Caddy liveness, API readiness, database certificate
expiry, disk usage, the restic repository and backup age. It uses only Docker,
`curl` and OpenSSL. Exit code `1` means at least one check failed.

A lightweight external uptime check on `https://<hostname>/healthz` is also
useful. Do not expose `/readyz`.

### 6.2 systemd timers

Copy the units to `/etc/systemd/system/` and enable:

```bash
sudo cp deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now trippocket-stack.service
sudo systemctl enable --now trippocket-backup.timer \
  trippocket-prune-backups.timer trippocket-prune-auth.timer trippocket-ops-check.timer
```

The default schedule is:

| Unit | When | What |
| --- | --- | --- |
| `trippocket-stack.service` | boot | `docker compose up -d` (requires `COMPOSE_PROFILES=tunnel` in `.env` and re-rendering for the tunnel) |
| `trippocket-backup.timer` | daily 23:30 UTC + up to 5 min | encrypted `pg_dump` stream into restic |
| `trippocket-prune-backups.timer` | Monday 04:30 UTC + up to 15 min | restic retention + sampled integrity check |
| `trippocket-prune-auth.timer` | daily | bounded auth-state retention through the admin CLI |
| `trippocket-ops-check.timer` | hourly + up to 5 min | API, database, TLS and latest matching snapshot in the configured repository |

Start `sudo systemctl start trippocket-ops-check.service` once after the first
backup. A successful service updates `/var/lib/trippocket-ops-check/success`.
This timestamp records verification time. The backup volume separately records
the completion time of the last upload. Inspect with
`systemctl list-timers 'trippocket-*'` and `journalctl -u trippocket-backup.service`.

### 6.3 Auth retention

Migration 005 provides a bounded prune function. `scripts/prune-auth.sh` calls it
with `PRUNE_BATCH` (default 5000) for at most `PRUNE_MAX_ROUNDS` rounds (default
20), so a large backlog cannot lock the database. It runs as the migrator, never
as the runtime role or the superuser.

### 6.4 Certificate and TLS rotation

```bash
./scripts/rotate-db-tls.sh server   # re-sign the server cert, restart PostgreSQL
./scripts/rotate-db-tls.sh ca       # replace the CA + server cert, recreate clients
```

Both rotation paths restart PostgreSQL and cause a brief connection outage.
CA rotation also requires recreating API/migrator/backup jobs. The old CA copy
in `secrets/ca-backup-<timestamp>/` is useful for rollback, but it does not decrypt
backups: restic needs its repository password. Retain the Better Auth secret
separately if restored sessions must remain valid. `check-db-tls.sh` fails when the server certificate expires within 30
days, so wire it into monitoring.

---

## 7. Encrypted backups

### 7.1 What is backed up

`deploy/backup/backup.sh` streams a single `pg_dump --format=custom
--data-only` snapshot into `restic backup --stdin-from-command -- pg_dump ...`. It includes **all** auth,
invitation, OTP/rate-limit, business, fund and sync metadata. Schema is not
dumped: the restore replays reviewed migrations. No plaintext dump is written to
the host. If the dump fails, restic cancels publication and no incomplete snapshot becomes
`latest`; the job exits non-zero and preserves the last good backup.

The backup role is read-only with `BYPASSRLS`, so it can read every tenant
without superuser access. This is a deliberate privileged boundary; protect its
password like any other production secret.

### 7.2 Make it offsite (mandatory)

The default `RESTIC_REPOSITORY=/backup/repo` is a local encrypted repository. It
proves encryption but does **not** survive disk or host loss. Set an offsite
repository and credentials, for example S3/B2 or an authenticated HTTPS REST
repository. SFTP is not configured in this image (SSH keys and known-host
verification would require a separate reviewed adapter):

```bash
RESTIC_REPOSITORY=s3:https://s3.eu-central-003.backblazeb2.com/trippocket-backups
# In the operator .env, set literal provider credentials:
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
```

Keep the restic password and provider credentials outside the repository. Losing
them makes every snapshot unreadable. Store a copy in a password manager and in
a sealed offline location.

Provider credentials are rendered only into the private `backup.env` and
loaded by Compose on the host. REST backends can use `RESTIC_REST_USERNAME` and
`RESTIC_REST_PASSWORD`. The backup password comes from the private restic secret.

### 7.3 Retention and locking

`prune` applies 7 daily and 4 weekly snapshots by default and runs a sampled
`restic check`. A `flock` on `/backup/state/backup.lock` prevents a backup and a
prune from overlapping. Backups use the stable `RESTIC_BACKUP_HOST` and
`RESTIC_BACKUP_TAG` namespace (defaults `trippocket` / `trippocket-db-v1`),
not container hostnames. Restore, retention and monitoring filter that namespace
and `/trippocket.dump`; unrelated snapshots in a shared repository are preserved.
Monitoring reads the actual repository snapshot time, and fails if the copy is
missing, unavailable or older than 36 hours, even if a local success file is fresh.
Snapshots made by the earlier unreviewed scripts under tag `trippocket` are not
automatically trusted; verify them separately before any manual recovery.

Run a backup manually:

```bash
./scripts/backup-once.sh
./scripts/prune-backups.sh
```

### 7.4 Verify encryption

From a trusted machine with the restic password:

```bash
restic -r <repository> snapshots
restic -r <repository> check
```

The test suite also asserts that a known plaintext marker and `CREATE TABLE` are
absent from the raw repository files, and that a snapshot can be restored into a
new database.

---

## 8. Restore runbook

Restore into a **new empty database**, never over the live one, then verify and
only then repoint the runtime.

```bash
cd /opt/trippocket/deploy

# For a protected snapshot only, export TRIPPOCKET_KEY_PATH with the absolute
# host path to its separate wrapping key. Unset it for a legacy snapshot.
TARGET=trippocket_restore_$(date -u +%Y%m%d%H%M%S)
RESTORE_TARGET_DATABASE="$TARGET" \
RESTORE_CONFIRM="RESTORE_$TARGET" \
  ./scripts/restore-from-backup.sh --snapshot latest --start-api
```

To recover an older version, replace `latest` with its full restic snapshot ID
or a unique prefix of 8 to 64 lowercase hexadecimal characters. The restore job
resolves the ID within the configured backup host, tag and `/trippocket.dump`
path. Missing and ambiguous IDs stop the restore. If migrations have already
run in a disposable target, use a fresh database name for the next attempt.

Guards:

* The default target family is `trippocket_restore_*` with a nonempty lowercase alphanumeric or underscore suffix, up to 63 characters in total.
* The live `trippocket` target additionally requires
  `RESTORE_ALLOW_PRODUCTION=YES_I_HAVE_A_VERIFIED_BACKUP`.
* The target must be explicitly confirmed with `RESTORE_CONFIRM=RESTORE_<target>`.
* An existing database with tables is refused; there is no merge or overwrite.
* Data streams from restic into `pg_restore`; no plaintext dump is left behind.

The script:

1. creates the empty database owned by the migrator and revokes `PUBLIC`;
2. applies reviewed migrations as the migration role;
3. streams the snapshot through `pg_restore --no-owner --no-privileges`;
4. re-applies least-privilege grants (`backup-grants`);
5. runs `sql/verify-restore.sql` to assert migrations, ownership, `FORCE RLS`,
   grant boundaries and row counts;
6. for a protected snapshot, runs a read-only check of every historical
   payload, fingerprint, current record and relationship with the recovered
   key, even when the optional HTTP check is disabled.
7. optionally starts a temporary API against the target and requires `/readyz`
   to pass.

If all checks pass, schedule a short maintenance window, stop the API, point
`DATABASE_URL`/`MIGRATION_DATABASE_URL` at the restored database, recreate the
API, and verify readiness and a real login/sync. Keep the old database until the
new one has been exercised.

Production is never a default restore target. Practice this runbook on a
disposable stack before you need it.

---

## 9. Security model and limitations

* **Client IP.** Caddy resolves `CF-Connecting-IP` only when the peer is the
  cloudflared container. It overwrites `X-Forwarded-For`,
  `X-Forwarded-Proto` and related headers before proxying to the API. The API
  trusts only Caddy's `/32`. A forged header from a local or direct client is
  ignored; the test suite proves the resolved Caddy client IP is the real socket
  address.
* **True client IP at the API.** The API sees the address Caddy resolved. With
  the supported chain this is the Cloudflare-observed client IP. If you add a
  proxy or another ingress in front of cloudflared, re-derive trust deliberately;
  do not widen `TRUSTED_PROXY_CIDRS` or Caddy `trusted_proxies` to a wildcard.
* **TLS.** Public TLS is terminated at Cloudflare; the tunnel-to-Caddy leg is
  private HTTP. PostgreSQL connections require TLS with `verify-full`. An
  unencrypted connection is rejected by `pg_hba.conf`.
* **Roles.** `trippocket_app` has DML only, no DDL and no `BYPASSRLS`.
  `trippocket_migrator` owns DDL, has no `CREATEROLE`, and does not own the
  runtime. `trippocket_backup` is SELECT-only with `BYPASSRLS`. Only `db-setup`
  uses the PostgreSQL superuser, and only for idempotent role bootstrap.
* **RLS.** Tenant tables have `FORCE ROW LEVEL SECURITY`; the runtime sets the
  owner per transaction. The restore verifier fails if any table is missing it.
* **Headers and caching.** API responses are `no-store`; the app shell is
  `no-store`; hashed assets are immutable; the service worker is `no-cache`;
  `/login/` is a separate document without COEP. HSTS is emitted only when the
  request arrives over HTTPS.
* **No public admin surface.** Backups, migrations, pruning and invitations are
  invoked through local scripts/jobs only.
* **Availability.** If the VM or tunnel is down, cloud sync stops. The installed
  PWA still opens from local SQLite and queues changes; backup jobs also stop, so
  keep the offsite backup schedule running on an independent host if that risk
  matters to you.
* **Host compromise.** Root on the VM, the Docker daemon, `deploy/secrets/` or
  the restic credentials can read all data. This is not a multi-tenant hardened
  platform.

---

## 10. Migrating from macOS to Windows (or another VM host)

For the first Hyper-V VM on the user's Windows laptop, see the batched
[Windows setup guide](windows-host-setup.md) and `deploy/windows/create-home-server.ps1`.
This is preparation for a local Linux VM, not a public deployment. Confirm
Windows security updates before exposing the service publicly.

Docker Desktop on Apple silicon can run this stack for evaluation. For an
always-on deployment, move to a Linux VM.

**Do not copy containers, Docker volumes or the macOS virtual disk as the
migration mechanism.** Copy source, configuration and secrets, then rebuild
images and restore the database from a verified encrypted backup.

1. On the Mac, run a fresh backup and verify it by restoring into a disposable
   database with §8. Copy the restic password and repository credentials.
2. On Windows, enable Hyper-V if the edition supports it; otherwise install
   VirtualBox. Do not remove Windows or disable required features blindly.
3. Create a Linux VM with 2 vCPU, 4 GB RAM and a virtual disk large enough for
   PostgreSQL, Docker images and the local restic cache. Confirm the machine has
   at least 8 GB before allocating 4 GB.
4. Install Docker Engine + Compose plugin in the VM. Copy the repository,
   `deploy/.env`, `deploy/secrets/`, `deploy/cloudflared/config.yml` and the
   built `dist-web-pilot/`. Preserve `0600`/`0700` permissions.
5. Re-run `scripts/render-env.sh` in `deploy/`, then build and start the stack
   (`docker compose --env-file compose.env up -d --build`).
   Run migrations; the database starts empty.
6. Restore the verified snapshot into the new database with §8, verify, then
   switch the runtime database.
7. Reinstall or restart the Cloudflare tunnel on the new host with the same
   tunnel UUID/credentials, update the DNS route if needed, and confirm HTTPS.
8. Enable the systemd timers, disable VM sleep/hibernate, and configure the VM
   to start on boot. Test a reboot.
9. Keep offsite backups running independently. If Windows sleeps or the VM is
   off, the public service and backups stop.

Hints, not guarantees:

* Use a bridged or NAT network with outbound access; no inbound port forward is
  needed.
* If the clock or disk is slow, PostgreSQL recovery takes longer; do not set
  aggressive `stop_grace_period` values.
* Windows Editions without Hyper-V can still use VirtualBox, but performance and
  autostart behavior vary by machine. Validate on the actual hardware before
  promising uptime.

---

## 11. Tests

The deploy package ships automatable checks that use a unique Compose project,
unique volumes and a temporary directory. They never touch the developer
`trippocket` database, `deploy/.env` or `deploy/secrets/`, and clean up only their
own resources.

```bash
deploy/tests/scripts/test-static.sh   # Compose model, policy, pinning
deploy/tests/scripts/test-backup-failures.sh # failed dumps, retention, missing copies
python3 deploy/tests/scripts/test-env-literals.py # credentials end to end
deploy/tests/scripts/test-stack.sh    # TLS, RLS, local + network restore, Linux uid permissions
# After npm run build:web:pilot, also serve the actual export through Caddy:
TEST_REAL_WEB_BUNDLE=1 deploy/tests/scripts/test-stack.sh
# Optional rehearsal of the direct and Tailscale edges with the same export:
python3 -B deploy/tests/scripts/test-edge-release.py
deploy/tests/scripts/run-all.sh
```

The stack test disables external egress and pins Turnstile/SMTP hostnames to
loopback, so it makes no real email or Turnstile request. It asserts:

* only Caddy publishes a loopback port; database and API have none;
* non-root users, read-only root filesystems, dropped capabilities,
  `no-new-privileges`, memory/PID limits, no Docker socket;
* SPA deep links, header/CSP/cache policy, WASM MIME, `/login/` split and
  `/readyz` returning 404;
* all versioned migrations, `FORCE RLS`, role boundaries and least-privilege grants;
* `verify-full` TLS works and unencrypted TCP is rejected;
* forged forwarding headers do not become the resolved client IP;
* an encrypted backup contains no plaintext marker or schema;
* a restore into a disposable database preserves business/auth/sync data, passes
  `verify-restore.sql`, and starts a ready API.

With `TEST_REAL_WEB_BUNDLE=1`, it also serves the actual Expo export and checks
the app document, login split, install manifest and SQLite WASM through Caddy.
The optional edge test uses a local Docker context, internal networks and no
published ports. A client container trusts only the disposable Caddy CA for
`trippocket.test`. It checks HTTPS, redirects, API access and all offline files
before and after recreating the outer proxy, then verifies that stopping the
proxy leaves the private API ready. The same test exercises a local PROXY v2
client, per-IP admission limits and the [Funnel listener](pilot-https.md#условия-для-funnel).
The host trust store and Tailscale configuration stay unchanged.
The separate root `npm run test:web:e2e` exercises browser flows with the CSP
read from `deploy/Caddyfile`. Also test real SMTP,
Turnstile, public HTTPS and installation on physical iOS/Android phones.

Machine requirements: Docker with Compose >= 2.30, `openssl`, `curl` and Python 3 for
the static config assertions.

---

## 12. Remaining operator fields

Before going live, you must supply:

* the real public hostname and Cloudflare DNS/tunnel UUID;
* a working SMTP relay plus SPF/DKIM/DMARC records;
* real Turnstile site/secret keys for the hostname;
* an offsite restic repository and its credentials;
* the VM/host sizing and autostart policy for your hardware;
* a decision about how long to retain the old CA and old database after a
  restore or migration.
