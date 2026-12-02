import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

type ProviderMode = 'ok' | 'rate_limit_then_ok' | 'always_500';

interface ProviderCall {
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

// Stands in for external-provider. The mode decides each answer from the x-attempt header.
let mode: ProviderMode = 'ok';
// When set, overrides the mode: the status to answer on each attempt (200 after the list ends).
let statusByAttempt: number[] | undefined;
let providerCalls: ProviderCall[] = [];
const stub: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk: Buffer) => {
    raw += chunk.toString();
  });
  req.on('end', () => {
    const body = JSON.parse(raw) as Record<string, unknown>;
    providerCalls.push({ headers: req.headers, body });
    const attempt = req.headers['x-attempt'];
    let status = 200;
    if (mode === 'always_500') status = 500;
    if (mode === 'rate_limit_then_ok' && attempt === '1') status = 429;
    if (statusByAttempt) status = statusByAttempt[Number(attempt) - 1] ?? 200;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        status === 200
          ? { task_id: body['task_id'], output: 'stub output', usage: { tokens_used: 321, steps: 3 } }
          : { error: 'stub error' },
      ),
    );
  });
});

let app: ReturnType<typeof buildApp>;

const execute = { jobId: 'job-1', jobName: 'unit job', agentType: 'code-reviewer', inputData: 'diff' };

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  app = buildApp({ externalProviderUrl: `http://127.0.0.1:${port}` });
});

beforeEach(() => {
  providerCalls = [];
  statusByAttempt = undefined;
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('agent-adapter', () => {
  it('GET /health answers ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('translates the job for the provider and answers 200 with the usage', async () => {
    mode = 'ok';
    const res = await app.inject({ method: 'POST', url: '/execute', payload: execute });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ output: 'stub output', tokensUsed: 321, steps: 3 });
    expect(providerCalls).toHaveLength(1);
    expect(providerCalls[0]?.headers['x-attempt']).toBe('1');
    expect(providerCalls[0]?.body).toMatchObject({
      task_id: 'job-1',
      user_payload: 'diff',
      max_tokens: 1000,
      system_instruction: expect.stringContaining('code review agent'),
    });
  });

  it('retries once after a 429 and returns the second attempt', async () => {
    mode = 'rate_limit_then_ok';
    const res = await app.inject({
      method: 'POST',
      url: '/execute',
      headers: { 'x-simulate-scenario': 'rate_limit' },
      payload: execute,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ tokensUsed: 321 });
    expect(providerCalls.map((c) => c.headers['x-attempt'])).toEqual(['1', '2']);
    expect(providerCalls.every((c) => c.headers['x-simulate-scenario'] === 'rate_limit')).toBe(true);
  });

  it('does not retry a 500 and answers 502 with the provider status', async () => {
    mode = 'always_500';
    const res = await app.inject({ method: 'POST', url: '/execute', payload: execute });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'External provider failed with status 500', providerStatus: 500 });
    expect(providerCalls).toHaveLength(1);
  });

  it('rejects an invalid body with 400 without calling the provider', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/execute',
      payload: { ...execute, agentType: 'poet' },
    });
    expect(res.statusCode).toBe(400);
    expect(providerCalls).toHaveLength(0);
  });
});

// Characterization of POST /execute before the retry loop is extracted (R4): requests sent to the
// provider, the retry decisions and the responses, pinned against the original handler.
describe('agent-adapter: POST /execute', () => {
  const run = () => app.inject({ method: 'POST', url: '/execute', payload: execute });

  it('sends the provider task_id, system_instruction, user_payload and max_tokens as JSON', async () => {
    mode = 'ok';
    await run();
    expect(Object.keys(providerCalls[0]?.body ?? {})).toEqual(['task_id', 'system_instruction', 'user_payload', 'max_tokens']);
    expect(providerCalls[0]?.headers['content-type']).toBe('application/json');
  });

  it('retries a 504 once and fails with 502 and the last status after two attempts', async () => {
    statusByAttempt = [504, 504];
    const res = await run();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'External provider failed with status 504', providerStatus: 504 });
    expect(providerCalls.map((c) => c.headers['x-attempt'])).toEqual(['1', '2']);
  });

  it('retries a 429 once and fails with 429 when the second attempt is also rate limited', async () => {
    statusByAttempt = [429, 429];
    const res = await run();
    expect(res.json()).toEqual({ error: 'External provider failed with status 429', providerStatus: 429 });
    expect(providerCalls).toHaveLength(2);
  });

  it('returns the second attempt status when a retry fails with a non-retryable status', async () => {
    statusByAttempt = [504, 500];
    const res = await run();
    expect(res.json()).toEqual({ error: 'External provider failed with status 500', providerStatus: 500 });
    expect(providerCalls).toHaveLength(2);
  });

  it('does not retry a 400', async () => {
    statusByAttempt = [400];
    const res = await run();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'External provider failed with status 400', providerStatus: 400 });
    expect(providerCalls).toHaveLength(1);
  });

  it('answers 502 with a null status, without retrying, when the provider is unreachable', async () => {
    // A port that was just free: the connection is refused.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const unreachable = buildApp({ externalProviderUrl: `http://127.0.0.1:${port}` });
    try {
      const res = await unreachable.inject({ method: 'POST', url: '/execute', payload: execute });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'External provider unreachable', providerStatus: null });
    } finally {
      await unreachable.close();
    }
  });
});

// Characterization of x-simulate-scenario handling. Node.js joins repeated headers into one string
// ("a, b"), so through HTTP (and app.inject) a handler never sees an array: only the string, the
// empty string and the missing header are observable.
describe('agent-adapter: x-simulate-scenario forwarding to the provider', () => {
  async function forwardedScenario(headers: Record<string, string | string[]>) {
    mode = 'ok';
    const res = await app.inject({ method: 'POST', url: '/execute', headers, payload: execute });
    expect(res.statusCode).toBe(200);
    expect(providerCalls).toHaveLength(1);
    return providerCalls[0]?.headers['x-simulate-scenario'];
  }

  it('forwards a plain value unchanged', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': 'normal' })).toBe('normal');
  });

  it('does not forward an empty value', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': '' })).toBeUndefined();
  });

  it('does not forward a missing header', async () => {
    expect(await forwardedScenario({})).toBeUndefined();
  });

  it('forwards a repeated header as the joined string Node.js produces', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': ['normal', 'timeout'] })).toBe('normal, timeout');
  });
});
