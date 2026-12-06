import { z } from 'zod';

const emailSchema = z.email();

/**
 * Better Auth lowercases email addresses before storage and lookup. We also
 * trim whitespace before handing an address to the library so every code path
 * uses the same canonical value.
 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  return emailSchema.safeParse(normalizeEmail(raw)).success;
}

export function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  return local.slice(0, 80);
}
