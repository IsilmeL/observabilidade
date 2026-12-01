// Characterization tests: they pin the behavior of v1.0.0 through the gateway, so refactorings can prove
// they preserved it. Run against a live stack: npm run stack:backend, then npm run test:e2e.
import { beforeAll, describe, expect, it } from 'vitest';
import { balance, gateway, submitJob } from './support.js';

const TRACE_ID = /^[0-9a-f]{32}$/;

beforeAll(async () => {
  // Start from a known balance, so the suite does not depend on earlier runs.
  const reset = await gateway<{ balance: number }>('POST', '/api/credits/reset');
  expect(reset.status).toBe(200);
  expect(reset.body).toEqual({ balance: 1000 });
});

describe('gateway', () => {
  it('rejects a request without x-api-key with 401', async () => {
    const res = await gateway('GET', '/api/jobs', { apiKey: null });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Missing x-api-key header' });
  });

  it('answers 429 to some of 25 requests sent within one second', async () => {
    const apiKey = `e2e-burst-${Date.now()}`;
    const startedAt = performance.now();
    const results = await Promise.all(
      Array.from({ length: 25 }, () => gateway('GET', '/api/jobs', { apiKey })),
    );
    const elapsedMs = performance.now() - startedAt;
    const statuses = results.map((r) => r.status);

    expect(elapsedMs).toBeLessThan(1000);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(20);
    expect(statuses.every((s) => s === 200 || s === 429)).toBe(true);
  });
});

describe('jobs', () => {
  it('normal: 201 COMPLETED, and the balance drops by creditsConsumed', async () => {
    const before = await balance();
    const res = await submitJob('normal');

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('COMPLETED');
    expect(res.body.creditsConsumed).toBeGreaterThan(0);
    expect(res.body.traceId).toMatch(TRACE_ID);
    expect(await balance()).toBe(before - res.body.creditsConsumed);
  });

  it('rate_limit: the adapter retries and the job completes with 201', async () => {
    const res = await submitJob('rate_limit');
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('COMPLETED');
    expect(res.body.creditsConsumed).toBeGreaterThan(0);
  });

  it('timeout: 502 FAILED after two provider attempts, in roughly 4–7 s', async () => {
    const before = await balance();
    const res = await submitJob('timeout');

    expect(res.status).toBe(502);
    expect(res.body.status).toBe('FAILED');
    expect(res.body.creditsConsumed).toBe(0);
    expect(res.body.error).toBe('External provider failed with status 504');
    expect(res.elapsedMs).toBeGreaterThan(4000);
    expect(res.elapsedMs).toBeLessThan(7000);
    expect(await balance()).toBe(before);
  });

  it('agent_error: 502 FAILED with no credits consumed', async () => {
    const before = await balance();
    const res = await submitJob('agent_error');

    expect(res.status).toBe(502);
    expect(res.body.status).toBe('FAILED');
    expect(res.body.creditsConsumed).toBe(0);
    expect(res.body.error).toBe('External provider failed with status 500');
    expect(await balance()).toBe(before);
  });

  it('unknown agentType: 400 with the exact error body', async () => {
    const res = await submitJob('normal', 'poet');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Unknown agentType 'poet'", traceId: expect.stringMatching(TRACE_ID) });
  });

  it('lists the jobs it ran, newest first, in GET /api/jobs', async () => {
    const res = await gateway<{ balance: number; jobs: Array<{ jobName: string }> }>('GET', '/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body.jobs.slice(0, 4).map((j) => j.jobName)).toEqual([
      'e2e agent_error',
      'e2e timeout',
      'e2e rate_limit',
      'e2e normal',
    ]);
  });
});
