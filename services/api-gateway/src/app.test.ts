import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

interface StubCall {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

// Stands in for core-business: records each call and answers 201 with a fixed body.
const calls: StubCall[] = [];
const stub: Server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk.toString();
  });
  req.on('end', () => {
    calls.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'COMPLETED', from: 'stub' }));
  });
});

let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  app = await buildApp({ coreBusinessUrl: `http://127.0.0.1:${port}` });
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('api-gateway', () => {
  it('GET /health answers ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('rejects /api requests without x-api-key with 401', async () => {
    const before = calls.length;
    const res = await app.inject({ method: 'GET', url: '/api/jobs' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Missing x-api-key header' });
    expect(calls.length).toBe(before);
  });

  it('forwards an authorized job to core-business with its body and scenario header', async () => {
    const job = { jobName: 'unit', agentType: 'summarizer', inputData: 'text' };
    const res = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: { 'x-api-key': 'proxy-key', 'x-simulate-scenario': 'rate_limit' },
      payload: job,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ status: 'COMPLETED', from: 'stub' });

    const call = calls.at(-1);
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe('/jobs');
    expect(call?.headers['x-simulate-scenario']).toBe('rate_limit');
    expect(call?.headers['x-api-key']).toBeUndefined();
    expect(JSON.parse(call?.body ?? '')).toEqual(job);
  });

  it('adds the CORS headers before the API key check, so the browser can read a 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/jobs', headers: { origin: 'http://localhost:5173' } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('answers a CORS preflight without an API key', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/jobs',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-api-key,x-simulate-scenario',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-headers']).toContain('x-simulate-scenario');
  });

  it('answers 429 once a key goes over 20 requests per second', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await app.inject({ method: 'GET', url: '/api/jobs', headers: { 'x-api-key': 'burst-key' } });
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 20).every((s) => s === 201)).toBe(true);
    expect(statuses[20]).toBe(429);

    // Another key has its own window.
    const other = await app.inject({ method: 'GET', url: '/api/jobs', headers: { 'x-api-key': 'other-key' } });
    expect(other.statusCode).toBe(201);
  });
});

// Characterization of x-simulate-scenario handling. Node.js joins repeated headers into one string
// ("a, b"), so through HTTP (and app.inject) a handler never sees an array: only the string, the
// empty string and the missing header are observable.
describe('api-gateway: x-simulate-scenario forwarding', () => {
  async function forwardedScenario(headers: Record<string, string | string[]>) {
    const res = await app.inject({
      method: 'GET',
      url: '/api/jobs',
      headers: { 'x-api-key': `scenario-${calls.length}`, ...headers },
    });
    expect(res.statusCode).toBe(201);
    return calls.at(-1)?.headers['x-simulate-scenario'];
  }

  it('forwards a plain value unchanged', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': 'timeout' })).toBe('timeout');
  });

  it('does not forward an empty value', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': '' })).toBeUndefined();
  });

  it('does not forward a missing header', async () => {
    expect(await forwardedScenario({})).toBeUndefined();
  });

  it('forwards a repeated header as the joined string Node.js produces', async () => {
    expect(await forwardedScenario({ 'x-simulate-scenario': ['timeout', 'agent_error'] })).toBe('timeout, agent_error');
  });
});
