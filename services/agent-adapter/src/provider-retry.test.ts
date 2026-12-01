import { describe, expect, it } from 'vitest';
import { callProviderWithRetry, PROVIDER_RETRY_POLICY, type RetryPolicy } from './provider-retry.js';

type Step = number | Error;

// A fake provider: each fetch answers the next step, a status or a thrown error (200 after the list ends).
function fakeCollaborators(steps: Step[]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const sleeps: number[] = [];
  const retries: Array<[number, number]> = [];
  return {
    requests,
    sleeps,
    retries,
    collaborators: {
      fetch: async (url: string, init: RequestInit) => {
        requests.push({ url, init });
        const step = steps[requests.length - 1] ?? 200;
        if (step instanceof Error) throw step;
        return new Response(JSON.stringify({ status: step }), { status: step });
      },
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      onRetry: (attempt: number, status: number) => {
        retries.push([attempt, status]);
      },
    },
  };
}

const call = { url: 'http://provider/v1/agent/run', body: '{"task_id":"job-1"}', scenario: undefined };
const headersOf = (init: RequestInit | undefined) => init?.headers as Record<string, string>;

describe('callProviderWithRetry', () => {
  it('succeeds on the first try without retrying', async () => {
    const fake = fakeCollaborators([200]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toMatchObject({ kind: 'success', attempts: 1, lastStatus: 200 });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ url: call.url, init: { method: 'POST', body: call.body } });
    expect(headersOf(fake.requests[0]?.init)).toEqual({ 'content-type': 'application/json', 'x-attempt': '1' });
    expect(fake.retries).toEqual([]);
    expect(fake.sleeps).toEqual([]);
  });

  it('retries a 429 once: two attempts, one onRetry call and one pause', async () => {
    const fake = fakeCollaborators([429, 200]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toMatchObject({ kind: 'success', attempts: 2, lastStatus: 200 });
    expect(fake.requests.map((r) => headersOf(r.init)['x-attempt'])).toEqual(['1', '2']);
    expect(fake.retries).toEqual([[1, 429]]);
    expect(fake.sleeps).toEqual([200]);
  });

  it('fails with 504 after two attempts when the provider times out twice', async () => {
    const fake = fakeCollaborators([504, 504]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toEqual({ kind: 'provider_failed', attempts: 2, lastStatus: 504 });
    expect(fake.retries).toEqual([[1, 504]]);
  });

  it('does not retry a 500', async () => {
    const fake = fakeCollaborators([500]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toEqual({ kind: 'provider_failed', attempts: 1, lastStatus: 500 });
    expect(fake.requests).toHaveLength(1);
    expect(fake.retries).toEqual([]);
  });

  it('reports a network error as unreachable, without retrying', async () => {
    const error = new TypeError('fetch failed');
    const fake = fakeCollaborators([error]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toEqual({ kind: 'unreachable', error, attempts: 1, lastStatus: null });
    expect(fake.requests).toHaveLength(1);
  });

  it('keeps the last status when a retry is unreachable', async () => {
    const fake = fakeCollaborators([429, new TypeError('fetch failed')]);
    const result = await callProviderWithRetry(call, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(result).toMatchObject({ kind: 'unreachable', attempts: 2, lastStatus: 429 });
  });

  it('passes the per-attempt timeout to fetch as an abort signal', async () => {
    const policy: RetryPolicy = { ...PROVIDER_RETRY_POLICY, attemptTimeoutMs: 20 };
    // A provider that never answers: only the signal ends the request.
    const hanging = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const started = performance.now();
    const result = await callProviderWithRetry(call, policy, { fetch: hanging, sleep: async () => {}, onRetry: () => {} });

    expect(result).toMatchObject({ kind: 'unreachable', attempts: 1 });
    expect((result as { error: Error }).error.name).toBe('TimeoutError');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('forwards the scenario header on every attempt', async () => {
    const fake = fakeCollaborators([429, 200]);
    await callProviderWithRetry({ ...call, scenario: 'rate_limit' }, PROVIDER_RETRY_POLICY, fake.collaborators);

    expect(fake.requests.map((r) => headersOf(r.init)['x-simulate-scenario'])).toEqual(['rate_limit', 'rate_limit']);
  });

  it('follows the policy object: more attempts and another delay', async () => {
    const policy: RetryPolicy = { ...PROVIDER_RETRY_POLICY, maxAttempts: 3, retryDelayMs: 7 };
    const fake = fakeCollaborators([504, 429, 504]);
    const result = await callProviderWithRetry(call, policy, fake.collaborators);

    expect(result).toEqual({ kind: 'provider_failed', attempts: 3, lastStatus: 504 });
    expect(fake.retries).toEqual([
      [1, 504],
      [2, 429],
    ]);
    expect(fake.sleeps).toEqual([7, 7]);
  });

  it('keeps the current policy: two attempts, 429 and 504 retried, 200 ms pause, 5 s per attempt', () => {
    expect(PROVIDER_RETRY_POLICY).toEqual({
      maxAttempts: 2,
      retryableStatuses: new Set([429, 504]),
      retryDelayMs: 200,
      attemptTimeoutMs: 5000,
    });
  });
});
