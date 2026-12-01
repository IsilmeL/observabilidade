import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, type ReadableSpan, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { metrics, SpanStatusCode, trace } from '@proto/otel-common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Characterization of the telemetry POST /execute emits: span names, attributes, events and
// status, and the retry counter's name, description and labels. The Grafana dashboards and the
// RUNBOOK depend on them. The providers are registered before app.ts is loaded, because it creates
// its meter at import.
const spanExporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })] }));
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const metricReader = new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 3_600_000 });
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [metricReader] }));

const { buildApp } = await import('./app.js');

// The status to answer on each attempt (200 after the list ends).
let statusByAttempt: number[] = [];
const stub: Server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const status = statusByAttempt[Number(req.headers['x-attempt']) - 1] ?? 200;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        status === 200 ? { task_id: 'job-1', output: 'ok', usage: { tokens_used: 50, steps: 2 } } : { error: 'stub' },
      ),
    );
  });
});

let app: ReturnType<typeof buildApp>;
const execute = { jobId: 'job-1', jobName: 'unit job', agentType: 'summarizer', inputData: 'text' };

const spans = (): ReadableSpan[] => spanExporter.getFinishedSpans();
const span = (name: string): ReadableSpan => {
  const found = spans().find((s) => s.name === name);
  if (!found) throw new Error(`no span named ${name}; got ${spans().map((s) => s.name).join(', ')}`);
  return found;
};
const run = () => app.inject({ method: 'POST', url: '/execute', payload: execute });

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  app = buildApp({ externalProviderUrl: `http://127.0.0.1:${port}` });
});

beforeEach(() => {
  statusByAttempt = [];
  spanExporter.reset();
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('agent-adapter telemetry: spans', () => {
  it('a first-try success emits translate-agent-payload and call-external-agent', async () => {
    await run();

    expect(spans().map((s) => s.name)).toEqual(['translate-agent-payload', 'call-external-agent']);
    expect(span('translate-agent-payload').attributes).toEqual({ 'job.id': 'job-1', 'job.agent_type': 'summarizer' });
    const call = span('call-external-agent');
    expect(call.attributes).toEqual({ 'agent.attempts': 1, 'agent.provider.status_code': 200 });
    expect(call.events).toEqual([]);
    expect(call.status.code).toBe(SpanStatusCode.UNSET);
  });

  it('a 429 then 200 records one retrying_external_agent event and two attempts', async () => {
    statusByAttempt = [429];
    await run();

    const call = span('call-external-agent');
    expect(call.attributes).toEqual({ 'agent.attempts': 2, 'agent.provider.status_code': 200 });
    expect(call.events.map((e) => [e.name, e.attributes])).toEqual([
      ['retrying_external_agent', { attempt: 1, status: 429 }],
    ]);
    expect(call.status.code).toBe(SpanStatusCode.UNSET);
  });

  it('two 504s end the span with an error and the last status', async () => {
    statusByAttempt = [504, 504];
    await run();

    const call = span('call-external-agent');
    expect(call.attributes).toEqual({ 'agent.attempts': 2, 'agent.provider.status_code': 504 });
    expect(call.events.map((e) => [e.name, e.attributes])).toEqual([
      ['retrying_external_agent', { attempt: 1, status: 504 }],
    ]);
    expect(call.status).toEqual({ code: SpanStatusCode.ERROR, message: 'provider returned 504' });
  });

  it('a 500 ends the span with an error after one attempt and no event', async () => {
    statusByAttempt = [500];
    await run();

    const call = span('call-external-agent');
    expect(call.attributes).toEqual({ 'agent.attempts': 1, 'agent.provider.status_code': 500 });
    expect(call.events).toEqual([]);
    expect(call.status).toEqual({ code: SpanStatusCode.ERROR, message: 'provider returned 500' });
  });

  it('an unreachable provider records the exception and has no status code attribute', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const unreachable = buildApp({ externalProviderUrl: `http://127.0.0.1:${port}` });
    try {
      await unreachable.inject({ method: 'POST', url: '/execute', payload: execute });
    } finally {
      await unreachable.close();
    }

    const call = span('call-external-agent');
    expect(call.attributes).toEqual({ 'agent.attempts': 1 });
    expect(call.events.map((e) => e.name)).toEqual(['exception']);
    expect(call.status).toEqual({ code: SpanStatusCode.ERROR, message: 'provider unreachable' });
  });
});

describe('agent-adapter telemetry: metrics', () => {
  it('counts retries in agent_provider_retries, labeled by status_code only', async () => {
    statusByAttempt = [429];
    await run();
    statusByAttempt = [504, 504];
    await run();

    metricExporter.reset();
    await metricReader.forceFlush();
    const all = metricExporter.getMetrics().flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics));
    expect(all.map((m) => m.descriptor.name)).toEqual(['agent_provider_retries']);
    const retries = all[0];
    expect(retries?.descriptor.description).toBe('Retries of external agent provider calls');
    const points = new Map(retries?.dataPoints.map((p) => [JSON.stringify(p.attributes), p.value]));
    expect(points.get(JSON.stringify({ status_code: '429' }))).toBeGreaterThanOrEqual(1);
    expect(points.get(JSON.stringify({ status_code: '504' }))).toBeGreaterThanOrEqual(1);
    for (const p of retries?.dataPoints ?? []) expect(Object.keys(p.attributes)).toEqual(['status_code']);
  });
});
