export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

const RETRY_MS = [500, 1000, 2000];

type Options = {
  body?: unknown;
  token?: string;
  /** Only for requests that are safe to repeat: the first try may have worked even if its answer was lost. */
  retry?: boolean;
  timeoutMs?: number;
};

/** Calls the API. GET unless there is a body. */
export async function api<T>(url: string, { body, token, retry = body === undefined, timeoutMs = 10_000 }: Options = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let failure: ApiError;
    try {
      const res = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const reply: any = await res.json().catch(() => ({}));
      if (res.ok) return reply as T;
      // Our own errors are { error }. The framework's put the text in `message`.
      failure = new ApiError(reply.message ?? reply.error ?? 'Something went wrong. Please try again.', res.status);
    } catch {
      failure = new ApiError('No connection. Check your internet and try again.', 0);
    }
    const temporary = failure.status === 0 || failure.status >= 500;
    if (!retry || !temporary || attempt >= RETRY_MS.length) throw failure;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
  }
}
