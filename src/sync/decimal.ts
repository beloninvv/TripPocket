/**
 * Decimal handling shared by the local capture/apply layer.
 *
 * The server stores decimals as bounded plain strings with up to 30 integer
 * digits and 324 fractional digits. SQLite (and the existing app model) stores
 * numbers as REAL. We therefore keep the original server strings in the shadow
 * table and only re-serialize a numeric field when its local value actually
 * changed.
 */

export const MAX_INTEGER_DIGITS = 30;
export const MAX_FRACTION_DIGITS = 324;
/** Longest allowed wire string: sign + 30 integer digits + dot + 324 fraction. */
export const MAX_DECIMAL_STRING_LENGTH = 1 + MAX_INTEGER_DIGITS + 1 + MAX_FRACTION_DIGITS;

const PLAIN_DECIMAL = /^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,324})?$/;
const EXPONENTIAL = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

export class DecimalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecimalError';
  }
}

/** True when `value` is a bounded, non-exponential decimal string. */
export function isPlainDecimal(value: string): boolean {
  return value.length <= MAX_DECIMAL_STRING_LENGTH && PLAIN_DECIMAL.test(value);
}

/** Validates a decimal string coming from the server. */
export function assertPlainDecimal(value: string, label = 'decimal'): string {
  if (!isPlainDecimal(value)) {
    throw new DecimalError(`${label} must be a bounded plain decimal string`);
  }
  return value;
}

/**
 * Converts a finite JS number to a plain decimal string without exponential
 * notation and without rounding significant digits. Throws for NaN, Infinity
 * and values that exceed the wire bounds.
 */
export function numberToPlainDecimal(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DecimalError('Decimal value must be a finite number');
  }
  if (value === 0) return '0';

  const text = String(value);
  const match = EXPONENTIAL.exec(text);
  if (!match) throw new DecimalError(`Cannot parse decimal number: ${text}`);

  const negative = match[1] === '-';
  const intPart = match[2] ?? '';
  const fracPart = match[3] ?? '';
  const exponent = match[4] ? Number(match[4]) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 10_000) {
    throw new DecimalError('Decimal exponent is out of range');
  }

  // `digits` is the significant digit sequence; the decimal point sits at
  // index `digits.length + (exponent - fracPart.length)`.
  let digits = `${intPart}${fracPart}`;
  const shift = exponent - fracPart.length;
  let decimalPosition = digits.length + shift;

  if (decimalPosition <= 0) {
    digits = `${'0'.repeat(-decimalPosition)}${digits}`;
    decimalPosition = 0;
  } else if (decimalPosition >= digits.length) {
    digits = `${digits}${'0'.repeat(decimalPosition - digits.length)}`;
    decimalPosition = digits.length;
  }

  let integerPart = digits.slice(0, decimalPosition).replace(/^0+(?=\d)/, '');
  let fractionPart = digits.slice(decimalPosition);
  if (integerPart === '') integerPart = '0';

  if (integerPart.length > MAX_INTEGER_DIGITS) {
    throw new DecimalError('Decimal value has too many integer digits');
  }
  if (fractionPart.length > MAX_FRACTION_DIGITS) {
    throw new DecimalError('Decimal value has too many fractional digits');
  }
  // A shortest round-trip number can never end in significant trailing zeros,
  // but exponent expansion can (for example 1.20e1). Normalizing them is safe
  // because it does not change the numeric value.
  fractionPart = fractionPart.replace(/0+$/, '');
  if (fractionPart.length > MAX_FRACTION_DIGITS) {
    throw new DecimalError('Decimal value has too many fractional digits');
  }

  const result = fractionPart ? `${integerPart}.${fractionPart}` : integerPart;
  return negative && result !== '0' ? `-${result}` : result;
}

/**
 * Converts a wire decimal string to the SQLite REAL model. The original string
 * must remain in the shadow row; this helper is only for the local mirror.
 */
export function decimalToNumber(value: string): number {
  assertPlainDecimal(value);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new DecimalError('Decimal value is not finite as a number');
  return parsed;
}

/** True when a SQLite REAL exactly represents the shadow decimal string. */
export function sameNumericValue(local: number | null, shadow: string | null): boolean {
  if (local === null || shadow === null) return false;
  const parsed = Number(shadow);
  return Number.isFinite(parsed) && parsed === local;
}

const NON_NEGATIVE_INT64 = /^(0|[1-9]\d{0,18})$/;
export const MAX_INT64 = 9_223_372_036_854_775_807n;

/**
 * True for a canonical non-negative int64 decimal string. The regex alone is
 * not enough: 9_999_999_999_999_999_999 has 19 digits but is larger than
 * PostgreSQL's bigint maximum, so the value is also compared without coercion.
 */
export function isVersionString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    NON_NEGATIVE_INT64.test(value) &&
    BigInt(value) <= MAX_INT64
  );
}

/** Compares two non-negative int64 decimal strings without coercion. */
export function compareVersion(a: string, b: string): number {
  if (!isVersionString(a) || !isVersionString(b)) {
    throw new DecimalError('Version must be a non-negative int64 decimal string');
  }
  const left = BigInt(a);
  const right = BigInt(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Exact comparison without losing fractional precision to SQLite/JS doubles. */
export function comparePlainDecimals(a: string, b: string): number {
  assertPlainDecimal(a);
  assertPlainDecimal(b);
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
  const scaled = (value: string): bigint => {
    const [integer, fraction = ''] = value.split('.');
    const negative = integer!.startsWith('-');
    const digits = integer!.replace('-', '') + fraction.padEnd(scale, '0');
    return BigInt((negative ? '-' : '') + digits);
  };
  const left = scaled(a);
  const right = scaled(b);
  return left < right ? -1 : left > right ? 1 : 0;
}
