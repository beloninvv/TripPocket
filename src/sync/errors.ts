/**
 * Portable sync errors shared by the transport, bootstrap and engine.
 *
 * The concrete error classes live here (instead of in `bootstrap.ts` or
 * `transport.ts`) so those two modules can both throw and catch the same
 * identity without an import cycle.
 */

/**
 * Explicit account mode is active but no account database is open (for example
 * during a switch). Callers must not silently fall back to the legacy wallet.
 */
export class SyncAccountSuspendedError extends Error {
  constructor() {
    super('Account database is suspended; no legacy wallet fallback is allowed');
    this.name = 'SyncAccountSuspendedError';
  }
}

/** The two versions shown to the user are no longer the versions to resolve. */
export class ConflictChangedError extends Error {
  constructor() {
    super('Sync conflict changed during review');
    this.name = 'ConflictChangedError';
  }
}

/** A sync response violated the wire contract; nothing may be written. */
export class SyncProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncProtocolError';
  }
}

/** The authenticated server user is not the owner this database belongs to. */
export class SyncAccountChangedError extends Error {
  constructor(readonly expected: string, readonly actual: string | null) {
    super('The authenticated server user changed');
    this.name = 'SyncAccountChangedError';
  }
}

/** The account database cannot be opened/bootstrapped for this user yet. */
export class SyncBootstrapRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncBootstrapRequiredError';
  }
}
