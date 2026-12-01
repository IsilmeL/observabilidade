import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, type ReadableSpan, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { metrics, SpanStatusCode, trace } from '@proto/otel-common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Characterization of the telemetry POST /jobs emits: span names, span attributes and status,
// metric names, descriptions and labels. The Grafana dashboards and the RUNBOOK depend on them.
// The providers are registered before app.ts is loaded, because it creates its meter at import.
const spanExporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })] }));
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const metricReader = new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 3_600_000 });
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [metricReader] }));

const { buildApp } = await import('./app.js');

let adapterReply: { status: number; body: unknown } = { status: 200, body: {} };
const stub: Server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(adapterReply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(adapterReply.body));
  });
});

let app: ReturnType<typeof buildApp>;
const job = { jobName: 'unit job', agentType: 'summarizer', inputData: 'some text' };

const spans = (): ReadableSpan[] => spanExporter.getFinishedSpans();
const span = (name: string): ReadableSpan => {
  const found = spans().find((s) => s.name === name);
  if (!found) throw new Error(`no span named ${name}; got ${spans().map((s) => s.name).join(', ')}`);
  return found;
};

beforeAll(async () => {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const { port } = stub.address() as AddressInfo;
  app = buildApp({ agentAdapterUrl: `http://127.0.0.1:${port}` });
});

beforeEach(async () => {
  await app.inject({ method: 'POST', url: '/credits/reset' });
  spanExporter.reset();
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('core-business telemetry: spans', () => {
  it('a completed job emits validate, adapter-call and settle spans with their attributes', async () => {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 95, steps: 3 } };
    const { jobId } = (await app.inject({ method: 'POST', url: '/jobs', payload: job })).json() as { jobId: string };

    expect(spans().map((s) => s.name)).toEqual(['validate-job-and-credits', 'prepare-agent-context', 'settle-credits']);
    expect(span('validate-job-and-credits').attributes).toEqual({ 'job.id': jobId, 'credits.balance': 1000 });
    expect(span('prepare-agent-context').attributes).toEqual({
      'job.id': jobId,
      'job.name': 'unit job',
      'job.agent_type': 'summarizer',
    });
    expect(span('settle-credits').attributes).toEqual({
      'job.id': jobId,
      'job.name': 'unit job',
      'job.agent_type': 'summarizer',
      'job.status': 'COMPLETED',
      'job.tokens_used': 95,
      'credits.consumed': 10,
      'credits.balance': 990,
    });
    for (const s of spans()) expect(s.status.code).toBe(SpanStatusCode.UNSET);
  });

  it('a failed job records the exception and the error status on settle-credits only', async () => {
    adapterReply = { status: 502, body: { error: 'External provider failed with status 500' } };
    const { jobId } = (await app.inject({ method: 'POST', url: '/jobs', payload: job })).json() as { jobId: string };

    // TD-05 (accepted): the span that makes the call ends without an error status.
    expect(span('prepare-agent-context').status.code).toBe(SpanStatusCode.UNSET);
    const settle = span('settle-credits');
    expect(settle.attributes).toEqual({
      'job.id': jobId,
      'job.name': 'unit job',
      'job.agent_type': 'summarizer',
      'job.status': 'FAILED',
      'credits.consumed': 0,
      'credits.balance': 1000,
    });
    expect(settle.status).toEqual({ code: SpanStatusCode.ERROR, message: 'External provider failed with status 500' });
    expect(settle.events.map((e) => e.name)).toEqual(['exception']);
    expect(settle.events[0]?.attributes?.['exception.message']).toBe('External provider failed with status 500');
  });

  it('an unknown agentType ends validate-job-and-credits with an error and emits no other span', async () => {
    await app.inject({ method: 'POST', url: '/jobs', payload: { ...job, agentType: 'poet' } });

    expect(spans().map((s) => s.name)).toEqual(['validate-job-and-credits']);
    expect(span('validate-job-and-credits').status).toEqual({ code: SpanStatusCode.ERROR, message: 'unknown agentType' });
  });

  it('insufficient credits end validate-job-and-credits with an error', async () => {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 10_000, steps: 3 } };
    await app.inject({ method: 'POST', url: '/jobs', payload: job });
    spanExporter.reset();

    await app.inject({ method: 'POST', url: '/jobs', payload: job });
    expect(spans().map((s) => s.name)).toEqual(['validate-job-and-credits']);
    expect(span('validate-job-and-credits').attributes['credits.balance']).toBe(0);
    expect(span('validate-job-and-credits').status).toEqual({
      code: SpanStatusCode.ERROR,
      message: 'insufficient credits',
    });
  });
});

describe('core-business telemetry: metrics', () => {
  it('records agent_jobs, agent_tokens_consumed and agent_job_duration with the same labels', async () => {
    adapterReply = { status: 200, body: { output: 'done', tokensUsed: 40, steps: 3 } };
    await app.inject({ method: 'POST', url: '/jobs', payload: job });
    adapterReply = { status: 502, body: { error: 'boom' } };
    await app.inject({ method: 'POST', url: '/jobs', payload: { ...job, agentType: 'extractor' } });

    metricExporter.reset();
    await metricReader.forceFlush();
    const all = metricExporter.getMetrics().flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics));
    const byName = new Map(all.map((m) => [m.descriptor.name, m]));
    expect([...byName.keys()].sort()).toEqual(['agent_job_duration', 'agent_jobs', 'agent_tokens_consumed']);

    const jobs = byName.get('agent_jobs');
    expect(jobs?.descriptor.description).toBe('Agent jobs by type and final status');
    expect(jobs?.dataPoints.map((p) => p.attributes)).toEqual(
      expect.arrayContaining([
        { agent_type: 'summarizer', status: 'COMPLETED' },
        { agent_type: 'extractor', status: 'FAILED' },
      ]),
    );

    const tokens = byName.get('agent_tokens_consumed');
    expect(tokens?.descriptor.description).toBe('Tokens consumed by agent jobs');
    // Failed jobs consume no tokens, so only the completed job's agent type appears.
    expect(tokens?.dataPoints.map((p) => p.attributes)).toEqual([{ agent_type: 'summarizer' }]);

    const duration = byName.get('agent_job_duration');
    expect(duration?.dataPointType).toBe(DataPointType.HISTOGRAM);
    expect(duration?.descriptor).toMatchObject({ description: 'End-to-end agent job duration', unit: 'ms' });
    expect(duration?.dataPoints.map((p) => p.attributes)).toEqual(
      expect.arrayContaining([{ agent_type: 'summarizer' }, { agent_type: 'extractor' }]),
    );
  });
});
