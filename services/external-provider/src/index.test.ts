import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let app: typeof import('./index.js').app;

const run = { task_id: 'task-1', system_instruction: 'be brief', user_payload: 'text', max_tokens: 1000 };

// The provider sleeps 250–1100 ms on every call (and 1800 ms more on timeout). Fake setTimeout and
// advance the clock, so the suite never waits for real.
async function callProvider(headers: Record<string, string> = {}) {
  let settled = false;
  const pending = app.inject({ method: 'POST', url: '/v1/agent/run', headers, payload: run });
  void pending.finally(() => {
    settled = true;
  });
  // The sleep starts only after Fastify parses the body (setImmediate, not faked), so keep advancing until done.
  while (!settled) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return pending;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  process.env['PORT'] = '0';
  ({ app } = await import('./index.js'));
});

afterAll(async () => {
  await app.close();
  vi.useRealTimers();
});

describe('external-provider', () => {
  it('GET /health answers ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('normal scenario: 200 with output and usage', async () => {
    const res = await callProvider();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { task_id: string; output: string; usage: { tokens_used: number; steps: number } };
    expect(body.task_id).toBe('task-1');
    expect(body.output).toContain('task-1');
    expect(body.usage.steps).toBe(3);
    expect(Number.isInteger(body.usage.tokens_used)).toBe(true);
    expect(body.usage.tokens_used).toBeGreaterThanOrEqual(120);
    expect(body.usage.tokens_used).toBeLessThanOrEqual(850);
  });

  it('agent_error scenario: 500 with the error body', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'agent_error' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'agent_error', message: 'Agent execution failed' });
  });

  it('rate_limit scenario: 429 on the first attempt, 200 on the second', async () => {
    const first = await callProvider({ 'x-simulate-scenario': 'rate_limit', 'x-attempt': '1' });
    expect(first.statusCode).toBe(429);
    expect(first.json()).toEqual({ error: 'rate_limited', message: 'Too many requests' });

    const second = await callProvider({ 'x-simulate-scenario': 'rate_limit', 'x-attempt': '2' });
    expect(second.statusCode).toBe(200);
  });

  it('timeout scenario: 504 after the simulated delay', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'timeout' });
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: 'timeout', message: 'Agent execution timed out' });
  });

  it('rejects a body without task_id with 400', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/agent/run', payload: { ...run, task_id: '' } });
    expect(res.statusCode).toBe(400);
  });
});

// Characterization of x-simulate-scenario and x-attempt handling. Node.js joins repeated headers into
// one string ("a, b"), so through HTTP (and app.inject) a handler never sees an array: only the string,
// the empty string and the missing header are observable.
describe('external-provider: scenario and attempt headers', () => {
  it('treats an empty scenario as the normal scenario', async () => {
    const res = await callProvider({ 'x-simulate-scenario': '' });
    expect(res.statusCode).toBe(200);
  });

  it('treats a repeated scenario header ("agent_error, agent_error") as the normal scenario', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'agent_error, agent_error' });
    expect(res.statusCode).toBe(200);
  });

  it('treats an empty x-attempt as attempt 1', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'rate_limit', 'x-attempt': '' });
    expect(res.statusCode).toBe(429);
  });

  it('treats a non-numeric x-attempt as attempt 1', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'rate_limit', 'x-attempt': 'second' });
    expect(res.statusCode).toBe(429);
  });

  it('reads a repeated x-attempt ("2, 2") by its leading number', async () => {
    const res = await callProvider({ 'x-simulate-scenario': 'rate_limit', 'x-attempt': '2, 2' });
    expect(res.statusCode).toBe(200);
  });
});
