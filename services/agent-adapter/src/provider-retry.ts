// Calling external-provider with retries, separate from HTTP handling and telemetry: the handler
// passes the collaborators (fetch, sleep, onRetry) and maps the result to its response.

/** When and how to retry a provider call. */
export interface RetryPolicy {
  /** Attempts in total, including the first one. */
  maxAttempts: number;
  /** Provider statuses worth another attempt. Any other status fails at once. */
  retryableStatuses: ReadonlySet<number>;
  /** Pause before each new attempt. */
  retryDelayMs: number;
  /** Timeout of each attempt, passed to fetch as an abort signal. */
  attemptTimeoutMs: number;
}

// Each provider attempt takes at most 1100 + 1800 ms (timeout scenario).
export const PROVIDER_RETRY_POLICY: Readonly<RetryPolicy> = {
  maxAttempts: 2,
  retryableStatuses: new Set([429, 504]),
  retryDelayMs: 200,
  attemptTimeoutMs: 5000,
};

export interface ProviderCall {
  url: string;
  /** JSON body, sent unchanged on every attempt. */
  body: string;
  /** Forwarded as x-simulate-scenario when set. */
  scenario: string | undefined;
}

export interface ProviderCallCollaborators {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  /** Called before each retry with the attempt that failed and its status. */
  onRetry: (attempt: number, status: number) => void;
}

/** `attempts` is how many calls were made; `lastStatus` is the last status received, if any. */
export type ProviderCallResult =
  | { kind: 'success'; response: Response; attempts: number; lastStatus: number }
  | { kind: 'provider_failed'; attempts: number; lastStatus: number }
  | { kind: 'unreachable'; error: unknown; attempts: number; lastStatus: number | null };

export async function callProviderWithRetry(
  call: ProviderCall,
  policy: Readonly<RetryPolicy>,
  { fetch, sleep, onRetry }: ProviderCallCollaborators,
): Promise<ProviderCallResult> {
  let lastStatus: number | null = null;
  for (let attempt = 1; ; attempt++) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-attempt': String(attempt) };
    if (call.scenario) headers['x-simulate-scenario'] = call.scenario;

    let res: Response;
    try {
      res = await fetch(call.url, {
        method: 'POST',
        headers,
        body: call.body,
        signal: AbortSignal.timeout(policy.attemptTimeoutMs),
      });
    } catch (error) {
      return { kind: 'unreachable', error, attempts: attempt, lastStatus };
    }
    lastStatus = res.status;

    if (res.ok) return { kind: 'success', response: res, attempts: attempt, lastStatus };

    await res.body?.cancel();
    if (!policy.retryableStatuses.has(res.status)) return { kind: 'provider_failed', attempts: attempt, lastStatus };
    if (attempt >= policy.maxAttempts) return { kind: 'provider_failed', attempts: attempt, lastStatus };

    onRetry(attempt, res.status);
    await sleep(policy.retryDelayMs);
  }
}
