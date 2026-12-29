/** A single deadline covers connection, response headers and the entire body. */
export class RequestTimeout extends Error {
  constructor() {
    super('Request timed out');
    this.name = 'RequestTimeout';
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;

export async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal | null,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const aborted = () => new DOMException('Request cancelled', 'AbortError');
  if (parent?.aborted) throw aborted();
  let cancel!: (error: Error) => void;
  // Some browser network stacks do not promptly reject fetch on abort.
  const interrupted = new Promise<never>((_, reject) => {
    cancel = (error) => {
      reject(error);
      controller.abort();
    };
  });
  const stop = () => cancel(aborted());
  parent?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => cancel(new RequestTimeout()), timeoutMs);
  try {
    return await Promise.race([work(controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', stop);
  }
}

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Only retry a GET before any HTTP response. Both attempts and the body
 * share the original deadline, including when a browser ignores abort. */
export function fetchWithDeadline<T>(
  path: string,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  return withDeadline(async signal => {
    const send = (attempt: AbortSignal) => fetchImpl(path, { ...init, signal: attempt });
    // Keep the short cached-wallet startup check to a single attempt.
    if (init.method !== 'GET' || timeoutMs <= 1500 || offline()) {
      return read(await send(signal));
    }

    const first = new AbortController();
    const abort = () => first.abort();
    signal.addEventListener('abort', abort, { once: true });
    async function getResponse() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RequestTimeout()), Math.min(4000, timeoutMs / 2));
      });
      try {
        return await Promise.race([send(first.signal), stalled]);
      } catch (error) {
        first.abort();
        if (!(error instanceof TypeError || error instanceof RequestTimeout) ||
            signal.aborted || offline() || Date.now() >= deadline) throw error;
        return send(signal);
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      return await read(await getResponse());
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }, init.signal, timeoutMs);
}
