import proxyaddr from '@fastify/proxy-addr';
import { z } from 'zod';

const BOOLEAN_STRING = z.enum(['true', 'false']);
const NODE_ENV = z.enum(['development', 'test', 'production']);
const LOG_LEVEL = z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const SSL_MODE = z.enum(['disable', 'require', 'verify-full']);

function optionalString() {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).optional()
  );
}

const runtimeRawSchema = z.object({
  NODE_ENV: NODE_ENV.default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  PUBLIC_ORIGIN: z.string().trim().min(1),
  LOG_LEVEL: LOG_LEVEL.default('info'),
  AUTH_TEST_MODE: BOOLEAN_STRING.default('false'),

  DATABASE_URL: z.string().trim().min(1),
  MIGRATION_DATABASE_URL: optionalString(),
  ADMIN_DATABASE_URL: optionalString(),
  DATABASE_SSL_MODE: SSL_MODE.default('disable'),
  DATABASE_SSL_CA_PATH: optionalString(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),

  BETTER_AUTH_SECRET: z.string().min(32),

  SMTP_HOST: optionalString(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: BOOLEAN_STRING.optional(),
  SMTP_REQUIRE_TLS: BOOLEAN_STRING.default('true'),
  SMTP_REJECT_UNAUTHORIZED: BOOLEAN_STRING.default('true'),
  SMTP_USER: optionalString(),
  SMTP_PASS: optionalString(),
  SMTP_FROM: optionalString(),
  SMTP_REPLY_TO: optionalString(),
  SMTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  SMTP_GREETING_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  SMTP_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),

  TURNSTILE_SITE_KEY: optionalString(),
  TURNSTILE_SECRET_KEY: optionalString(),
  TURNSTILE_EXPECTED_HOSTNAME: optionalString(),
  TURNSTILE_EXPECTED_ACTION: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,32}$/)
    .default('trippocket-otp'),
  TURNSTILE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(15_000).default(5_000),

  TRUSTED_PROXY_CIDRS: z.string().default(''),
  ALLOW_PUBLIC_BIND: BOOLEAN_STRING.default('false'),

  OTP_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(3_600).default(60),
  OTP_EMAIL_HOURLY_LIMIT: z.coerce.number().int().min(1).max(1_000).default(5),
  OTP_IP_HOURLY_LIMIT: z.coerce.number().int().min(1).max(10_000).default(20),
  OTP_GLOBAL_DAILY_LIMIT: z.coerce.number().int().min(1).max(100_000).default(200),
  OTP_VERIFY_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  OTP_VERIFY_EMAIL_MAX: z.coerce.number().int().min(1).max(1_000).default(5),
  OTP_VERIFY_IP_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
  OTP_MIN_RESPONSE_MS: z.coerce.number().int().min(0).max(5_000).default(250),

  // Early, in-process abuse protection for the OTP endpoints. These limits
  // run before Turnstile verification and before any database work.
  OTP_HTTP_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
  OTP_HTTP_IP_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
  OTP_HTTP_GLOBAL_LIMIT: z.coerce.number().int().min(1).max(100_000).default(300),
  OTP_HTTP_MAX_INFLIGHT: z.coerce.number().int().min(1).max(1_000).default(16),
  OTP_HTTP_MAX_TRACKED_IPS: z.coerce.number().int().min(16).max(100_000).default(4_096),

  SYNC_WRAPPING_KEY_FILE: optionalString(),
  // In-process guard for authenticated sync work, keyed by session owner.
  SYNC_HTTP_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
  SYNC_HTTP_OWNER_LIMIT: z.coerce.number().int().min(1).max(100_000).default(120),
  SYNC_HTTP_GLOBAL_LIMIT: z.coerce.number().int().min(1).max(1_000_000).default(600),
  SYNC_HTTP_MAX_INFLIGHT_PER_OWNER: z.coerce.number().int().min(1).max(100).default(2),
  SYNC_HTTP_MAX_INFLIGHT: z.coerce.number().int().min(1).max(1_000).default(16),
  SYNC_HTTP_MAX_TRACKED_OWNERS: z.coerce.number().int().min(16).max(100_000).default(4_096),
});

const adminRawSchema = z.object({
  NODE_ENV: NODE_ENV.default('development'),
  DATABASE_URL: z.string().trim().min(1),
  MIGRATION_DATABASE_URL: optionalString(),
  ADMIN_DATABASE_URL: optionalString(),
  DATABASE_SSL_MODE: SSL_MODE.default('disable'),
  DATABASE_SSL_CA_PATH: optionalString(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
});

export class EnvValidationError extends Error {
  constructor(readonly variables: string[]) {
    super(`Invalid server environment: ${variables.join(', ')}`);
    this.name = 'EnvValidationError';
  }
}

export type NodeEnvironment = z.infer<typeof NODE_ENV>;

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  requireTls: boolean;
  rejectUnauthorized: boolean;
  user: string | null;
  pass: string | null;
  from: string;
  replyTo: string | null;
  connectionTimeoutMs: number;
  greetingTimeoutMs: number;
  socketTimeoutMs: number;
};

export type TurnstileConfig = {
  siteKey: string;
  secretKey: string;
  expectedHostname: string;
  expectedAction: string;
  timeoutMs: number;
};

export type Env = {
  nodeEnv: NodeEnvironment;
  isProduction: boolean;
  isTest: boolean;
  host: string;
  port: number;
  publicOrigin: string;
  publicHostname: string;
  secureCookies: boolean;
  logLevel: z.infer<typeof LOG_LEVEL>;
  authTestMode: boolean;
  databaseUrl: string;
  migrationDatabaseUrl: string | null;
  adminDatabaseUrl: string | null;
  databaseSslMode: z.infer<typeof SSL_MODE>;
  databaseSslCaPath: string | null;
  databasePoolMax: number;
  databaseConnectionTimeoutMs: number;
  databaseStatementTimeoutMs: number;
  authSecret: string;
  smtp: SmtpConfig | null;
  turnstile: TurnstileConfig | null;
  trustedProxyCidrs: string[];
  allowPublicBind: boolean;
  otp: {
    cooldownSeconds: number;
    emailHourlyLimit: number;
    ipHourlyLimit: number;
    globalDailyLimit: number;
    verifyWindowSeconds: number;
    verifyEmailMax: number;
    verifyIpMax: number;
    minResponseMs: number;
    http: {
      windowSeconds: number;
      ipLimit: number;
      globalLimit: number;
      maxInflight: number;
      maxTrackedIps: number;
    };
  };
  sync: {
    wrappingKeyFile: string | null;
    http: {
      windowSeconds: number;
      ownerLimit: number;
      globalLimit: number;
      maxInflightPerOwner: number;
      maxInflight: number;
      maxTrackedOwners: number;
    };
  };
};

export type AdminEnv = {
  nodeEnv: NodeEnvironment;
  isProduction: boolean;
  adminDatabaseUrl: string;
  runtimeDatabaseUrl: string;
  databaseSslMode: z.infer<typeof SSL_MODE>;
  databaseSslCaPath: string | null;
  databasePoolMax: number;
  databaseConnectionTimeoutMs: number;
  databaseStatementTimeoutMs: number;
};

type ParsedPostgresUrl = {
  raw: string;
  username: string;
  hostname: string;
  database: string;
};

function issueNames(error: z.ZodError): string[] {
  return [...new Set(error.issues.map((issue) => String(issue.path[0] ?? 'ENV')))].sort();
}

function parsePostgresUrl(name: string, raw: string, errors: string[]): ParsedPostgresUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    errors.push(name);
    return null;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    errors.push(name);
    return null;
  }
  if (!url.username || !url.hostname || url.pathname.length <= 1) {
    errors.push(name);
    return null;
  }
  return {
    raw,
    username: decodeURIComponent(url.username),
    hostname: url.hostname,
    database: url.pathname.replace(/^\//, ''),
  };
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function looksLikePlaceholder(value: string): boolean {
  const normalized = value.toLowerCase();
  return [
    'change_me',
    'change-me',
    'changeme',
    'replace_me',
    'replace-me',
    'example_secret',
    'your_secret',
    'dev-only',
    'dev_only',
    'placeholder',
  ].some((needle) => normalized.includes(needle));
}

function validateSecret(secret: string, isProduction: boolean, errors: string[]): boolean {
  if (new Set(secret).size < 10) {
    errors.push('BETTER_AUTH_SECRET');
    return false;
  }
  if (isProduction && looksLikePlaceholder(secret)) {
    errors.push('BETTER_AUTH_SECRET');
    return false;
  }
  return true;
}

function parseTrustedProxies(value: string, errors: string[]): string[] {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return [];
  for (const entry of entries) {
    if (entry === '*' || entry.toLowerCase() === 'true') {
      errors.push('TRUSTED_PROXY_CIDRS');
      return [];
    }
    const prefix = entry.includes('/') ? entry.slice(entry.indexOf('/') + 1) : null;
    if (prefix !== null && (!/^\d+$/.test(prefix) || Number(prefix) === 0)) {
      errors.push('TRUSTED_PROXY_CIDRS');
      return [];
    }
  }
  try {
    proxyaddr.compile(entries);
  } catch {
    errors.push('TRUSTED_PROXY_CIDRS');
    return [];
  }
  return entries;
}

function smtpAddressIsValid(value: string): boolean {
  const trimmed = value.trim();
  const address = trimmed.includes('<')
    ? trimmed.slice(trimmed.lastIndexOf('<') + 1, trimmed.lastIndexOf('>'))
    : trimmed;
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address);
}

function validateOrigin(raw: string, isProduction: boolean, errors: string[]): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    errors.push('PUBLIC_ORIGIN');
    return null;
  }
  if (raw !== url.origin) {
    errors.push('PUBLIC_ORIGIN');
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    errors.push('PUBLIC_ORIGIN');
    return null;
  }
  if (url.username || url.password) {
    errors.push('PUBLIC_ORIGIN');
    return null;
  }
  if (isProduction) {
    if (url.protocol !== 'https:' || isLoopbackHost(url.hostname)) {
      errors.push('PUBLIC_ORIGIN');
      return null;
    }
  } else if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    errors.push('PUBLIC_ORIGIN');
    return null;
  }
  return url;
}

function validateDatabaseSsl(
  mode: z.infer<typeof SSL_MODE>,
  hostname: string,
  isProduction: boolean,
  varName: string,
  errors: string[]
): void {
  if (isProduction && !isLoopbackHost(hostname) && mode !== 'verify-full') {
    errors.push(varName);
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = runtimeRawSchema.safeParse(source);
  if (!parsed.success) throw new EnvValidationError(issueNames(parsed.error));

  const raw = parsed.data;
  const errors: string[] = [];
  const isProduction = raw.NODE_ENV === 'production';
  const isTest = raw.NODE_ENV === 'test';
  const authTestMode = raw.AUTH_TEST_MODE === 'true';

  if (authTestMode && !isTest) {
    errors.push('AUTH_TEST_MODE');
  }

  const origin = validateOrigin(raw.PUBLIC_ORIGIN, isProduction, errors);
  const database = parsePostgresUrl('DATABASE_URL', raw.DATABASE_URL, errors);
  const migrationDatabase = raw.MIGRATION_DATABASE_URL
    ? parsePostgresUrl('MIGRATION_DATABASE_URL', raw.MIGRATION_DATABASE_URL, errors)
    : null;
  const adminDatabase = raw.ADMIN_DATABASE_URL
    ? parsePostgresUrl('ADMIN_DATABASE_URL', raw.ADMIN_DATABASE_URL, errors)
    : null;

  if (isProduction && database && database.username === 'postgres') {
    errors.push('DATABASE_URL');
  }
  if (isProduction && migrationDatabase && database && migrationDatabase.username === database.username) {
    errors.push('MIGRATION_DATABASE_URL');
  }
  if (isProduction && adminDatabase && database && adminDatabase.username === database.username) {
    errors.push('ADMIN_DATABASE_URL');
  }
  if (isProduction && isLoopbackHost(raw.HOST) === false && raw.ALLOW_PUBLIC_BIND !== 'true') {
    errors.push('HOST');
  }
  if (isProduction && (raw.LOG_LEVEL === 'debug' || raw.LOG_LEVEL === 'trace')) {
    errors.push('LOG_LEVEL');
  }

  validateDatabaseSsl(raw.DATABASE_SSL_MODE, database?.hostname ?? '', isProduction, 'DATABASE_SSL_MODE', errors);

  validateSecret(raw.BETTER_AUTH_SECRET, isProduction, errors);

  const trustedProxyCidrs = parseTrustedProxies(raw.TRUSTED_PROXY_CIDRS, errors);

  const smtpConfigured = raw.SMTP_HOST !== undefined || raw.SMTP_FROM !== undefined;
  const smtpRequired = isProduction || !authTestMode;
  if (smtpRequired) {
    if (raw.SMTP_HOST === undefined) errors.push('SMTP_HOST');
    if (raw.SMTP_FROM === undefined) errors.push('SMTP_FROM');
  }

  const smtpPort = raw.SMTP_PORT;
  const smtpSecure = raw.SMTP_SECURE ? raw.SMTP_SECURE === 'true' : smtpPort === 465;
  const smtpRequireTls = raw.SMTP_REQUIRE_TLS === 'true';
  const smtpRejectUnauthorized = raw.SMTP_REJECT_UNAUTHORIZED === 'true';

  let smtp: SmtpConfig | null = null;
  if (smtpConfigured && raw.SMTP_HOST && raw.SMTP_FROM) {
    if (smtpAddressIsValid(raw.SMTP_FROM) === false) {
      errors.push('SMTP_FROM');
    }
    if (raw.SMTP_REPLY_TO && smtpAddressIsValid(raw.SMTP_REPLY_TO) === false) {
      errors.push('SMTP_REPLY_TO');
    }
    if ((raw.SMTP_USER === undefined) !== (raw.SMTP_PASS === undefined)) {
      errors.push('SMTP_USER');
      errors.push('SMTP_PASS');
    }
    if (smtpPort === 465 && !smtpSecure) {
      errors.push('SMTP_SECURE');
    }
    if (
      isProduction &&
      !smtpSecure &&
      !smtpRequireTls &&
      !isLoopbackHost(raw.SMTP_HOST)
    ) {
      errors.push('SMTP_REQUIRE_TLS');
    }
    if (isProduction && !smtpRejectUnauthorized) {
      errors.push('SMTP_REJECT_UNAUTHORIZED');
    }
    smtp = {
      host: raw.SMTP_HOST,
      port: smtpPort,
      secure: smtpSecure,
      requireTls: smtpSecure ? false : smtpRequireTls,
      rejectUnauthorized: smtpRejectUnauthorized,
      user: raw.SMTP_USER ?? null,
      pass: raw.SMTP_PASS ?? null,
      from: raw.SMTP_FROM,
      replyTo: raw.SMTP_REPLY_TO ?? null,
      connectionTimeoutMs: raw.SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeoutMs: raw.SMTP_GREETING_TIMEOUT_MS,
      socketTimeoutMs: raw.SMTP_SOCKET_TIMEOUT_MS,
    };
  }

  const turnstileRequired = isProduction || !authTestMode;
  const turnstileConfigured =
    raw.TURNSTILE_SITE_KEY !== undefined && raw.TURNSTILE_SECRET_KEY !== undefined;
  if (turnstileRequired && !turnstileConfigured) {
    errors.push('TURNSTILE_SITE_KEY');
    errors.push('TURNSTILE_SECRET_KEY');
  }

  const expectedHostname = raw.TURNSTILE_EXPECTED_HOSTNAME ?? origin?.hostname ?? '';
  if (isProduction && origin && expectedHostname !== origin.hostname) {
    errors.push('TURNSTILE_EXPECTED_HOSTNAME');
  }
  if (isProduction && raw.TURNSTILE_SECRET_KEY && looksLikePlaceholder(raw.TURNSTILE_SECRET_KEY)) {
    errors.push('TURNSTILE_SECRET_KEY');
  }

  const turnstile: TurnstileConfig | null = turnstileConfigured
    ? {
        siteKey: raw.TURNSTILE_SITE_KEY as string,
        secretKey: raw.TURNSTILE_SECRET_KEY as string,
        expectedHostname,
        expectedAction: raw.TURNSTILE_EXPECTED_ACTION,
        timeoutMs: raw.TURNSTILE_TIMEOUT_MS,
      }
    : null;

  if (errors.length > 0) throw new EnvValidationError([...new Set(errors)].sort());

  if (!origin || !database) throw new EnvValidationError(['PUBLIC_ORIGIN', 'DATABASE_URL']);

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    isTest,
    host: raw.HOST,
    port: raw.PORT,
    publicOrigin: origin.origin,
    publicHostname: origin.hostname,
    secureCookies: origin.protocol === 'https:',
    logLevel: raw.LOG_LEVEL,
    authTestMode,
    databaseUrl: database.raw,
    migrationDatabaseUrl: migrationDatabase?.raw ?? null,
    adminDatabaseUrl: adminDatabase?.raw ?? null,
    databaseSslMode: raw.DATABASE_SSL_MODE,
    databaseSslCaPath: raw.DATABASE_SSL_CA_PATH ?? null,
    databasePoolMax: raw.DATABASE_POOL_MAX,
    databaseConnectionTimeoutMs: raw.DATABASE_CONNECTION_TIMEOUT_MS,
    databaseStatementTimeoutMs: raw.DATABASE_STATEMENT_TIMEOUT_MS,
    authSecret: raw.BETTER_AUTH_SECRET,
    smtp,
    turnstile,
    trustedProxyCidrs,
    allowPublicBind: raw.ALLOW_PUBLIC_BIND === 'true',
    otp: {
      cooldownSeconds: raw.OTP_COOLDOWN_SECONDS,
      emailHourlyLimit: raw.OTP_EMAIL_HOURLY_LIMIT,
      ipHourlyLimit: raw.OTP_IP_HOURLY_LIMIT,
      globalDailyLimit: raw.OTP_GLOBAL_DAILY_LIMIT,
      verifyWindowSeconds: raw.OTP_VERIFY_WINDOW_SECONDS,
      verifyEmailMax: raw.OTP_VERIFY_EMAIL_MAX,
      verifyIpMax: raw.OTP_VERIFY_IP_MAX,
      minResponseMs: raw.OTP_MIN_RESPONSE_MS,
      http: {
        windowSeconds: raw.OTP_HTTP_WINDOW_SECONDS,
        ipLimit: raw.OTP_HTTP_IP_LIMIT,
        globalLimit: raw.OTP_HTTP_GLOBAL_LIMIT,
        maxInflight: raw.OTP_HTTP_MAX_INFLIGHT,
        maxTrackedIps: raw.OTP_HTTP_MAX_TRACKED_IPS,
      },
    },
    sync: {
      wrappingKeyFile: raw.SYNC_WRAPPING_KEY_FILE ?? null,
      http: {
        windowSeconds: raw.SYNC_HTTP_WINDOW_SECONDS,
        ownerLimit: raw.SYNC_HTTP_OWNER_LIMIT,
        globalLimit: raw.SYNC_HTTP_GLOBAL_LIMIT,
        maxInflightPerOwner: raw.SYNC_HTTP_MAX_INFLIGHT_PER_OWNER,
        maxInflight: raw.SYNC_HTTP_MAX_INFLIGHT,
        maxTrackedOwners: raw.SYNC_HTTP_MAX_TRACKED_OWNERS,
      },
    },
  };
}

export function parseAdminEnv(source: Record<string, string | undefined>): AdminEnv {
  const parsed = adminRawSchema.safeParse(source);
  if (!parsed.success) throw new EnvValidationError(issueNames(parsed.error));

  const raw = parsed.data;
  const errors: string[] = [];
  const isProduction = raw.NODE_ENV === 'production';

  const runtimeDatabase = parsePostgresUrl('DATABASE_URL', raw.DATABASE_URL, errors);
  const migrationDatabase = raw.MIGRATION_DATABASE_URL
    ? parsePostgresUrl('MIGRATION_DATABASE_URL', raw.MIGRATION_DATABASE_URL, errors)
    : null;
  const adminDatabase = raw.ADMIN_DATABASE_URL
    ? parsePostgresUrl('ADMIN_DATABASE_URL', raw.ADMIN_DATABASE_URL, errors)
    : null;
  const selected = adminDatabase ?? migrationDatabase;

  if (!selected) {
    errors.push('MIGRATION_DATABASE_URL');
  }
  if (isProduction && selected && runtimeDatabase && selected.username === runtimeDatabase.username) {
    errors.push('MIGRATION_DATABASE_URL');
  }
  if (isProduction && runtimeDatabase && runtimeDatabase.username === 'postgres') {
    errors.push('DATABASE_URL');
  }
  if (selected) {
    validateDatabaseSsl(
      raw.DATABASE_SSL_MODE,
      selected.hostname,
      isProduction,
      'DATABASE_SSL_MODE',
      errors
    );
  }

  if (errors.length > 0) throw new EnvValidationError([...new Set(errors)].sort());
  if (!selected || !runtimeDatabase) throw new EnvValidationError(['DATABASE_URL', 'MIGRATION_DATABASE_URL']);

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    adminDatabaseUrl: selected.raw,
    runtimeDatabaseUrl: runtimeDatabase.raw,
    databaseSslMode: raw.DATABASE_SSL_MODE,
    databaseSslCaPath: raw.DATABASE_SSL_CA_PATH ?? null,
    databasePoolMax: raw.DATABASE_POOL_MAX,
    databaseConnectionTimeoutMs: raw.DATABASE_CONNECTION_TIMEOUT_MS,
    databaseStatementTimeoutMs: raw.DATABASE_STATEMENT_TIMEOUT_MS,
  };
}
