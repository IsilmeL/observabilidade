import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type ProviderMode = 'ok' | 'rate_limit_then_ok' | 'always_500';

interface ProviderCall {
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

// Stands in for external-provider. The mode decides each answer from the x-attempt header.
let mode: ProviderMode = 'ok';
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

let app: typeof import('./index.js').app;

const execute = { jobId: 'job-1', jobName: 'unit job', agentType: 'code-reviewer', inputData: 'diff' };

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  process.env['PORT'] = '0';
  process.env['EXTERNAL_PROVIDER_URL'] = `http://127.0.0.1:${port}`;
  ({ app } = await import('./index.js'));
});

beforeEach(() => {
  providerCalls = [];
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
