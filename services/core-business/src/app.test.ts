import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, creditCost } from './app.js';

// Stands in for agent-adapter. Each test sets the status and body it should answer with.
let adapterReply: { status: number; body: unknown; delayMs?: number } = { status: 200, body: {} };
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
    const { status, body: replyBody, delayMs = 0 } = adapterReply;
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(replyBody));
    }, delayMs);
  });
});

let app: ReturnType<typeof buildApp>;

const job = { jobName: 'unit job', agentType: 'summarizer', inputData: 'some text' };

async function balance(): Promise<number> {
  const res = await app.inject({ method: 'GET', url: '/jobs' });
  return (res.json() as { balance: number }).balance;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  app = buildApp({ agentAdapterUrl: `http://127.0.0.1:${port}` });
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

// Characterization of POST /jobs before it is decomposed (R2): status codes, response shapes,
// the credit math and the history, pinned against the original handler.
describe('core-business: POST /jobs', () => {
  const completed = (tokensUsed: number) => ({ status: 200, body: { output: 'done', tokensUsed, steps: 3 } });

  it('sends the adapter exactly jobId, jobName, agentType and inputData as JSON', async () => {
    adapterReply = completed(10);
    const res = await app.inject({ method: 'POST', url: '/jobs', payload: job });

    expect(adapterCalls).toHaveLength(1);
    expect(Object.keys(adapterCalls[0] ?? {})).toEqual(['jobId', 'jobName', 'agentType', 'inputData']);
    expect(adapterCalls[0]).toEqual({ ...job, jobId: (res.json() as { jobId: string }).jobId });
    expect(adapterHeaders[0]?.['content-type']).toBe('application/json');
  });

  it('answers 201 with the job record, its fields in a fixed order', async () => {
    adapterReply = completed(95);
    const res = await app.inject({ method: 'POST', url: '/jobs', payload: job });

    expect(res.statusCode).toBe(201);
    const record = res.json() as Record<string, unknown>;
    expect(Object.keys(record)).toEqual([
      'jobId',
      'jobName',
      'agentType',
      'traceId',
      'createdAt',
      'status',
      'creditsConsumed',
      'durationMs',
    ]);
    expect(record['createdAt']).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/));
  });

  it('rounds the cost up: 1 token costs 1 credit and 10 tokens cost 1 credit', async () => {
    adapterReply = completed(1);
    expect((await app.inject({ method: 'POST', url: '/jobs', payload: job })).json()).toMatchObject({ creditsConsumed: 1 });
    adapterReply = completed(10);
    expect((await app.inject({ method: 'POST', url: '/jobs', payload: job })).json()).toMatchObject({ creditsConsumed: 1 });
    adapterReply = completed(11);
    expect((await app.inject({ method: 'POST', url: '/jobs', payload: job })).json()).toMatchObject({ creditsConsumed: 2 });
    expect(await balance()).toBe(996);
  });

  it('clamps the charge to the balance, then rejects with 422 without calling the adapter', async () => {
    adapterReply = completed(9500); // costs 950: 50 credits left, exactly the minimum
    await app.inject({ method: 'POST', url: '/jobs', payload: job });
    expect(await balance()).toBe(50);

    adapterReply = completed(850); // costs 85, but only 50 are left
    const clamped = await app.inject({ method: 'POST', url: '/jobs', payload: job });
    expect(clamped.statusCode).toBe(201);
    expect(clamped.json()).toMatchObject({ status: 'COMPLETED', creditsConsumed: 50 });
    expect(await balance()).toBe(0);

    adapterCalls = [];
    const rejected = await app.inject({ method: 'POST', url: '/jobs', payload: job });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toEqual({ error: 'Insufficient credits: 0 available, 50 required', traceId: '' });
    expect(adapterCalls).toHaveLength(0);
  });

  it('uses "Agent adapter returned <status>" when the adapter error has no message', async () => {
    adapterReply = { status: 503, body: {} };
    const res = await app.inject({ method: 'POST', url: '/jobs', payload: job });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ status: 'FAILED', creditsConsumed: 0, error: 'Agent adapter returned 503' });
  });

  it('fails the job with 502 and charges nothing when the adapter is unreachable', async () => {
    // A port that was just free: the connection is refused.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const unreachable = buildApp({ agentAdapterUrl: `http://127.0.0.1:${port}` });
    try {
      const res = await unreachable.inject({ method: 'POST', url: '/jobs', payload: job });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ status: 'FAILED', creditsConsumed: 0, error: 'fetch failed' });
      expect(await balance()).toBe(1000);
    } finally {
      await unreachable.close();
    }
  });

  it('fails the job with 502 and charges nothing when the adapter does not answer in time', async () => {
    const { port } = stub.address() as AddressInfo;
    const impatient = buildApp({ agentAdapterUrl: `http://127.0.0.1:${port}`, adapterTimeoutMs: 50 });
    adapterReply = { ...completed(10), delayMs: 500 };
    try {
      const res = await impatient.inject({ method: 'POST', url: '/jobs', payload: job });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({
        status: 'FAILED',
        creditsConsumed: 0,
        error: 'The operation was aborted due to timeout',
      });
      expect(await balance()).toBe(1000);
    } finally {
      await impatient.close();
    }
  });

  it('keeps failed jobs in the history, newest first, with their error', async () => {
    adapterReply = completed(10);
    const ok = (await app.inject({ method: 'POST', url: '/jobs', payload: job })).json() as { jobId: string };
    adapterReply = { status: 502, body: { error: 'boom' } };
    const failed = (await app.inject({ method: 'POST', url: '/jobs', payload: job })).json() as { jobId: string };

    const { jobs } = (await app.inject({ method: 'GET', url: '/jobs' })).json() as { jobs: Array<Record<string, unknown>> };
    expect(jobs[0]).toMatchObject({ jobId: failed.jobId, status: 'FAILED', error: 'boom' });
    expect(jobs[1]).toMatchObject({ jobId: ok.jobId, status: 'COMPLETED' });
  });

  it('caps the history at the 50 most recent jobs', async () => {
    adapterReply = completed(1);
    const ids: string[] = [];
    for (let i = 0; i < 55; i++) {
      ids.push(((await app.inject({ method: 'POST', url: '/jobs', payload: job })).json() as { jobId: string }).jobId);
    }

    const res = await app.inject({ method: 'GET', url: '/jobs' });
    const body = res.json() as { balance: number; jobs: Array<{ jobId: string }> };
    expect(Object.keys(body)).toEqual(['balance', 'jobs']);
    expect(body.jobs).toHaveLength(50);
    expect(body.jobs.map((j) => j.jobId)).toEqual(ids.slice(5).reverse());
  });

  it('does not record a rejected job in the history', async () => {
    const before = ((await app.inject({ method: 'GET', url: '/jobs' })).json() as { jobs: unknown[] }).jobs;
    await app.inject({ method: 'POST', url: '/jobs', payload: { ...job, agentType: 'poet' } });
    const after = ((await app.inject({ method: 'GET', url: '/jobs' })).json() as { jobs: unknown[] }).jobs;
    expect(after).toEqual(before);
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

describe('creditCost', () => {
  it('charges one credit per started block of 10 tokens', () => {
    expect(creditCost(0)).toBe(0);
    expect(creditCost(1)).toBe(1);
    expect(creditCost(10)).toBe(1);
    expect(creditCost(11)).toBe(2);
    expect(creditCost(850)).toBe(85);
  });
});
