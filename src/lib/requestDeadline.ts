/** A single deadline covers connection, response headers and the entire body. */
export class RequestTimeout extends Error {
  constructor() {
    super('Request timed out');
    this.name = 'RequestTimeout';
  }
}

export async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal | null,
  timeoutMs = 15_000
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
