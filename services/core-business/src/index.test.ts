import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Stands in for agent-adapter. Each test sets the status and body it should answer with.
let adapterReply: { status: number; body: unknown } = { status: 200, body: {} };
let adapterCalls: Array<Record<string, unknown>> = [];
let adapterHeaders: Array<IncomingMessage['headers']> = [];
const stub: Server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk.toString();
  });
  req.on('end', () => {
    adapterCalls.push(JSON.parse(body) as Record<string, unknown>);
    adapterHeaders.push(req.headers);
    res.writeHead(adapterReply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(adapterReply.body));
  });
});

let app: typeof import('./index.js').app;

const job = { jobName: 'unit job', agentType: 'summarizer', inputData: 'some text' };

async function balance(): Promise<number> {
  const res = await app.inject({ method: 'GET', url: '/jobs' });
  return (res.json() as { balance: number }).balance;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  process.env['PORT'] = '0';
  process.env['AGENT_ADAPTER_URL'] = `http://127.0.0.1:${port}`;
  ({ app } = await import('./index.js'));
});

beforeEach(async () => {
  adapterCalls = [];
  adapterHeaders = [];
  await app.inject({ method: 'POST', url: '/credits/reset' });
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('core-business', () => {
  it('GET /health answers ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('rejects an unknown agentType with 400 and never calls the adapter', async () => {
    const res = await app.inject({ method: 'POST', url: '/jobs', payload: { ...job, agentType: 'poet' } });
    expect(res.statusCode).toBe(400);
    // Without telemetry loaded there is no active span, so traceId is empty.
    expect(res.json()).toEqual({ error: "Unknown agentType 'poet'", traceId: '' });
    expect(adapterCalls).toHaveLength(0);
    expect(await balance()).toBe(1000);
  });

  it('completes a job with 201 and charges ceil(tokensUsed / 10) credits', async () => {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 95, steps: 3 } };
    const res = await app.inject({
      method: 'POST',
      url: '/jobs',
      headers: { 'x-simulate-scenario': 'normal' },
      payload: job,
    });

    expect(res.statusCode).toBe(201);
    const record = res.json() as Record<string, unknown>;
    expect(record).toMatchObject({
      jobName: 'unit job',
      agentType: 'summarizer',
      status: 'COMPLETED',
      creditsConsumed: 10,
    });
    expect(record['jobId']).toEqual(expect.any(String));
    expect(record['durationMs']).toEqual(expect.any(Number));
    expect(await balance()).toBe(990);

    expect(adapterCalls).toHaveLength(1);
    expect(adapterCalls[0]).toMatchObject({ jobName: 'unit job', agentType: 'summarizer', inputData: 'some text' });

    const history = await app.inject({ method: 'GET', url: '/jobs' });
    expect((history.json() as { jobs: unknown[] }).jobs[0]).toMatchObject({ jobId: record['jobId'] });
  });

  it('fails the job with 502 and charges nothing when the adapter returns an error', async () => {
    adapterReply = { status: 502, body: { error: 'External provider failed with status 500', providerStatus: 500 } };
    const res = await app.inject({ method: 'POST', url: '/jobs', payload: job });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({
      status: 'FAILED',
      creditsConsumed: 0,
      error: 'External provider failed with status 500',
    });
    expect(await balance()).toBe(1000);
  });

  it('resets the balance with POST /credits/reset', async () => {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 500, steps: 3 } };
    await app.inject({ method: 'POST', url: '/jobs', payload: job });
    expect(await balance()).toBe(950);

    const res = await app.inject({ method: 'POST', url: '/credits/reset' });
    expect(res.json()).toEqual({ balance: 1000 });
  });
});

// Characterization of x-simulate-scenario handling. Node.js joins repeated headers into one string
// ("a, b"), so through HTTP (and app.inject) a handler never sees an array: only the string, the
// empty string and the missing header are observable.
describe('core-business: x-simulate-scenario forwarding to the adapter', () => {
  async function forwardedScenario(headers: Record<string, string | string[]>) {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 10, steps: 3 } };
    const res = await app.inject({ method: 'POST', url: '/jobs', headers, payload: job });
    expect(res.statusCode).toBe(201);
    expect(adapterHeaders).toHaveLength(1);
    return adapterHeaders[0]?.['x-simulate-scenario'];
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
