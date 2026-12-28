import { readFileSync } from 'node:fs';
import { config as loadDotenv } from 'dotenv';
import { EnvValidationError, parseAdminEnv } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { isValidEmail, normalizeEmail } from '../lib/email.js';
import { eraseUsage } from '../metrics/service.js';
import { buildMetricsReport, renderMetricsHtml } from '../metrics/report.js';

type Command = 'add' | 'remove' | 'list';

export type ParsedArgs =
  | { kind: 'registration'; action: 'open'; origin: string }
  | { kind: 'registration'; action: 'status' | 'close' }
  | { kind: 'metrics' }
  | { kind: 'erase'; email: string }
  | {
      kind: 'invite';
      command: Command;
      email?: string;
      note?: string;
      by?: string;
    }
  | {
      kind: 'prune';
      batch: number;
      sendRetentionDays: number;
      verifyRetentionDays: number;
      sessionGraceHours: number;
    };

const DEFAULT_PRUNE_BATCH = 5_000;
const DEFAULT_RETENTION_DAYS = 7;

function usage(): never {
  console.error(
    [
      'Usage:',
      '  npm run admin -- invite add <email> [--note <text>] [--by <text>]',
      '  npm run admin -- invite remove <email>',
      '  npm run admin -- invite list',
      '  npm run admin -- registration status | close',
      '  npm run admin -- registration open https://host < verified-owner-email-file',
      '  npm run --silent admin -- metrics report',
      '  npm run admin -- metrics erase <email>',
      '  npm run admin -- maintenance prune [--batch <n>] [--send-days <n>]',
      '      [--verify-days <n>] [--session-grace-hours <n>]',
    ].join('\n')
  );
  process.exit(2);
}

function integerFlag(raw: string, name: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) usage();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    console.error(`${name} must be an integer between ${min} and ${max}.`);
    process.exit(2);
  }
  return value;
}

function parsePruneArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    kind: 'prune',
    batch: DEFAULT_PRUNE_BATCH,
    sendRetentionDays: DEFAULT_RETENTION_DAYS,
    verifyRetentionDays: DEFAULT_RETENTION_DAYS,
    sessionGraceHours: 0,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!value) usage();
    if (flag === '--batch') {
      parsed.batch = integerFlag(value, '--batch', 1, 100_000);
    } else if (flag === '--send-days') {
      parsed.sendRetentionDays = integerFlag(value, '--send-days', 1, 3_650);
    } else if (flag === '--verify-days') {
      parsed.verifyRetentionDays = integerFlag(value, '--verify-days', 1, 3_650);
    } else if (flag === '--session-grace-hours') {
      parsed.sessionGraceHours = integerFlag(value, '--session-grace-hours', 0, 720);
    } else {
      usage();
    }
    index += 1;
  }

  return parsed;
}

function parseArgs(argv: string[]): ParsedArgs {
  if (argv[0] === 'registration') {
    if (argv.length === 2 && (argv[1] === 'status' || argv[1] === 'close')) {
      return { kind: 'registration', action: argv[1] };
    }
    if (argv[1] !== 'open' || argv.length !== 3 || !URL.canParse(argv[2]!)) usage();
    const url = new URL(argv[2]!);
    if (url.protocol !== 'https:' || url.origin !== argv[2] || process.stdin.isTTY) usage();
    return { kind: 'registration', action: 'open', origin: url.origin };
  }
  if (argv[0] === 'metrics' && argv[1] === 'report' && argv.length === 2) return { kind: 'metrics' };
  if (argv[0] === 'metrics' && argv[1] === 'erase' && argv.length === 3) {
    const email = normalizeEmail(argv[2]!);
    if (!isValidEmail(email)) usage();
    return { kind: 'erase', email };
  }
  if (argv[0] === 'maintenance') {
    if (argv[1] !== 'prune') usage();
    return parsePruneArgs(argv.slice(2));
  }

  if (argv[0] !== 'invite') usage();
  const command = argv[1];
  if (command !== 'add' && command !== 'remove' && command !== 'list') usage();

  if (command === 'list') {
    if (argv.length !== 2) usage();
    return { kind: 'invite', command };
  }

  const email = argv[2];
  if (!email) usage();

  const parsed: ParsedArgs = { kind: 'invite', command, email };
  for (let index = 3; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!value) usage();
    if (flag === '--note' && command === 'add') {
      parsed.note = value;
    } else if (flag === '--by' && command === 'add') {
      parsed.by = value;
    } else {
      usage();
    }
    index += 1;
  }

  return parsed;
}

async function main(): Promise<void> {
  loadDotenv({ path: process.env.ENV_FILE ?? '.env', quiet: true });
  const parsedArgs = parseArgs(process.argv.slice(2));
  const env = parseAdminEnv(process.env);

  const pool = createPool({
    connectionString: env.adminDatabaseUrl,
    sslMode: env.databaseSslMode,
    sslCaPath: env.databaseSslCaPath,
    max: 2,
    connectionTimeoutMs: env.databaseConnectionTimeoutMs,
    statementTimeoutMs: env.databaseStatementTimeoutMs,
    applicationName: 'trippocket-admin',
    onError: () => undefined,
  });

  try {
    if (parsedArgs.kind === 'registration') {
      if (parsedArgs.action === 'open') {
        const owner = normalizeEmail(readFileSync(0, 'utf8'));
        if (!isValidEmail(owner)) usage();
        const result = await pool.query(
          `WITH configured AS (
             INSERT INTO registration_policy (recipient, origin, enabled)
               SELECT u.email, $2, true FROM "user" u JOIN allowed_emails a ON a.email = u.email
               WHERE u.email = $1 AND u."emailVerified"
                 AND NOT EXISTS (SELECT 1 FROM blocked_emails WHERE email = u.email)
             ON CONFLICT (singleton) DO UPDATE SET enabled = true
               WHERE registration_policy.recipient = EXCLUDED.recipient
                 AND registration_policy.origin = EXCLUDED.origin
             RETURNING singleton
           ), existing AS (
             INSERT INTO signup_notices(user_id, state)
               SELECT u.id, 'skip' FROM "user" u JOIN allowed_emails a ON a.email = u.email
               WHERE u."emailVerified" AND EXISTS (SELECT FROM configured)
               ON CONFLICT DO NOTHING
           )
           SELECT singleton FROM configured`,
          [owner, parsedArgs.origin]
        );
        if (result.rowCount !== 1) {
          console.error('Expected an existing verified member and the original owner and origin.');
          process.exitCode = 1;
          return;
        }
      } else if (parsedArgs.action === 'close') {
        await pool.query('UPDATE registration_policy SET enabled = false');
      }
      const { rows } = await pool.query(
        `SELECT coalesce((SELECT app_registration_open(origin) FROM registration_policy), false) AS open,
                count(*) FILTER (WHERE state = 'pending') AS pending,
                count(*) FILTER (WHERE state = 'sending') AS sending,
                count(*) FILTER (WHERE state = 'sent') AS sent,
                count(*) FILTER (WHERE state = 'failed') AS failed
           FROM signup_notices`
      );
      console.log(JSON.stringify(rows[0]));
      return;
    }
    if (parsedArgs.kind === 'erase') {
      const erased = await eraseUsage(pool, parsedArgs.email);
      if (!erased) {
        console.error('Participant not found.');
        process.exitCode = 1;
      } else {
        console.log('Usage erased. Account excluded from future collection.');
      }
      return;
    }
    if (parsedArgs.kind === 'metrics') {
      // One database statement fixes the report's date and activity window
      // even when a run crosses Moscow midnight. No per-person output.
      const { rows } = await pool.query<{
        today: string;
        activity: Parameters<typeof buildMetricsReport>[0];
      }>(`SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD') AS today,
                 coalesce(json_agg(r), '[]'::json) AS activity
            FROM public.trippocket_pilot_report() r`);
      process.stdout.write(renderMetricsHtml(buildMetricsReport(rows[0]!.activity, rows[0]!.today)));
      return;
    }

    if (parsedArgs.kind === 'prune') {
      const result = await pool.query<{
        verification_deleted: string;
        sessions_deleted: string;
        send_events_deleted: string;
        verify_events_deleted: string;
        metrics_days_deleted: string;
        metrics_events_deleted: string;
      }>(
        `SELECT verification_deleted::text,
                sessions_deleted::text,
                send_events_deleted::text,
                verify_events_deleted::text,
                public.trippocket_prune_metrics($4)::text AS metrics_days_deleted,
                public.trippocket_prune_events($4)::text AS metrics_events_deleted
           FROM app_prune_auth_state($1, $2, $3, $4)`,
        [
          parsedArgs.sendRetentionDays * 86_400,
          parsedArgs.verifyRetentionDays * 86_400,
          parsedArgs.sessionGraceHours * 3_600,
          parsedArgs.batch,
        ]
      );
      const row = result.rows[0];
      console.log(
        [
          `Expired sign-in codes removed: ${row?.verification_deleted ?? '0'}.`,
          `Expired sessions removed: ${row?.sessions_deleted ?? '0'}.`,
          `OTP send events removed: ${row?.send_events_deleted ?? '0'}.`,
          `OTP verify events removed: ${row?.verify_events_deleted ?? '0'}.`,
          `Expired activity days removed: ${row?.metrics_days_deleted ?? '0'}.`,
          `Expired usage events removed: ${row?.metrics_events_deleted ?? '0'}.`,
          `Batch limit: ${parsedArgs.batch} row(s) per table per run.`,
        ].join(' ')
      );
      return;
    }

    if (parsedArgs.command === 'list') {
      const result = await pool.query<{
        email: string;
        created_at: string;
        created_by: string | null;
        note: string | null;
      }>(
        `SELECT email, created_at, created_by, note
           FROM allowed_emails
          ORDER BY email`
      );
      if (result.rows.length === 0) {
        console.log('No invitations.');
        return;
      }
      for (const row of result.rows) {
        const extras = [
          row.created_by ? `by=${row.created_by}` : null,
          row.note ? `note=${row.note}` : null,
        ].filter(Boolean);
        console.log(
          `${row.email}  created=${row.created_at}${extras.length > 0 ? `  ${extras.join('  ')}` : ''}`
        );
      }
      return;
    }

    const rawEmail = parsedArgs.email as string;
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      console.error('Invalid email address.');
      process.exitCode = 1;
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 8830))', [email]);
      if (parsedArgs.command === 'add') {
        await client.query('DELETE FROM blocked_emails WHERE email = $1', [email]);
        const inserted = await client.query(
          `INSERT INTO allowed_emails (email, created_by, note)
           VALUES ($1, $2, $3)
           ON CONFLICT (email) DO NOTHING`,
          [email, parsedArgs.by ?? null, parsedArgs.note ?? null]
        );
        await client.query('COMMIT');
        console.log(inserted.rowCount === 1 ? 'Invitation added.' : 'Already invited.');
        return;
      }
      await client.query('INSERT INTO blocked_emails(email) VALUES ($1) ON CONFLICT DO NOTHING', [email]);
      await client.query('UPDATE registration_policy SET enabled = false WHERE recipient = $1', [email]);
      await client.query(
        `UPDATE signup_notices SET state = 'skip' WHERE state = 'pending'
           AND user_id IN (SELECT id FROM "user" WHERE email = $1)`, [email]
      );
      const removed = await client.query(
        'DELETE FROM allowed_emails WHERE email = $1 RETURNING email',
        [email]
      );
      const sessions = await client.query(
        `DELETE FROM "session"
          USING "user"
          WHERE "session"."userId" = "user".id
            AND "user".email = $1`,
        [email]
      );
      const verifications = await client.query(
        'DELETE FROM verification WHERE identifier = $1',
        [`sign-in-otp-${email}`]
      );
      await client.query('COMMIT');

      console.log(
        [
          removed.rowCount === 1
            ? 'Invitation removed. Address blocked.'
            : 'No invitation existed. Address blocked.',
          `Revoked sessions: ${sessions.rowCount ?? 0}.`,
          `Cleared pending sign-in codes: ${verifications.rowCount ?? 0}.`,
          'The user row and business data are preserved.',
        ].join(' ')
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    console.error(error.message);
  } else {
    console.error(
      JSON.stringify({
        event: 'admin_command_failed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      })
    );
  }
  process.exitCode = 1;
});
