/**
 * Account identity/generation guard for the future UI stage.
 *
 * A screen can capture the identity when it starts an async read/conversion and
 * assert it immediately before writing. After a different account is opened,
 * the old identity is stale and a delayed save must fail instead of writing to
 * the new account's database.
 */
export type AccountIdentity = {
  ownerId: string;
  generation: number;
};

export class AccountIdentityMismatchError extends Error {
  constructor(readonly expected: AccountIdentity, readonly current: AccountIdentity | null) {
    super('The active account changed before this write');
    this.name = 'AccountIdentityMismatchError';
  }
}

export function assertAccountIdentity(
  current: AccountIdentity | null,
  expected: AccountIdentity
): void {
  if (
    current === null ||
    current.generation !== expected.generation ||
    current.ownerId !== expected.ownerId
  ) {
    throw new AccountIdentityMismatchError(expected, current);
  }
}
