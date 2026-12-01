// Runtime check of the CLAUDE.md telemetry rule: a job's trace crosses the four services, the retry is
// recorded as a span event, and core-business logs carry trace_id and span_id. Reads Grafana's HTTP API
// through the datasource proxy, polling because spans and logs are exported in batches.
import { beforeAll, describe, expect, it } from 'vitest';
import { GRAFANA_URL, poll, submitJob } from './support.js';

const SERVICES = ['api-gateway', 'core-business', 'agent-adapter', 'external-provider'];

interface Datasource {
  uid: string;
  type: string;
}

interface OtlpAttribute {
  key: string;
  value: { stringValue?: string };
}

interface OtlpSpan {
  name: string;
  events?: Array<{ name: string }>;
}

interface OtlpResourceSpans {
  resource?: { attributes?: OtlpAttribute[] };
  scopeSpans?: Array<{ spans?: OtlpSpan[] }>;
}

interface TraceSummary {
  services: Set<string>;
  spans: OtlpSpan[];
}

let tempoUid: string;
let lokiUid: string;
let normalTraceId: string;
let rateLimitTraceId: string;

async function grafana<T>(path: string): Promise<T> {
  const res = await fetch(`${GRAFANA_URL}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return (await res.json()) as T;
}

async function fetchTrace(traceId: string): Promise<TraceSummary | undefined> {
  const body = await grafana<{ batches?: OtlpResourceSpans[]; trace?: { resourceSpans?: OtlpResourceSpans[] } }>(
    `/api/datasources/proxy/uid/${tempoUid}/api/traces/${traceId}`,
  ).catch(() => undefined);
  const batches = body?.batches ?? body?.trace?.resourceSpans ?? [];
  if (batches.length === 0) return undefined;

  const services = new Set<string>();
  const spans: OtlpSpan[] = [];
  for (const batch of batches) {
    const name = batch.resource?.attributes?.find((a) => a.key === 'service.name')?.value.stringValue;
    if (name) services.add(name);
    for (const scope of batch.scopeSpans ?? []) spans.push(...(scope.spans ?? []));
  }
  return { services, spans };
}

beforeAll(async () => {
  const datasources = await poll(async () => {
    const list = await grafana<Datasource[]>('/api/datasources');
    return list.some((d) => d.type === 'tempo') && list.some((d) => d.type === 'loki') ? list : undefined;
  });
  tempoUid = datasources.find((d) => d.type === 'tempo')?.uid ?? '';
  lokiUid = datasources.find((d) => d.type === 'loki')?.uid ?? '';

  const normal = await submitJob('normal');
  expect(normal.status).toBe(201);
  normalTraceId = normal.body.traceId;

  const rateLimited = await submitJob('rate_limit');
  expect(rateLimited.status).toBe(201);
  rateLimitTraceId = rateLimited.body.traceId;
});

describe('telemetry', () => {
  it('the trace of a normal job has spans from the four backend services', async () => {
    const trace = await poll(async () => {
      const t = await fetchTrace(normalTraceId);
      return t && SERVICES.every((s) => t.services.has(s)) ? t : undefined;
    });
    expect([...trace.services]).toEqual(expect.arrayContaining(SERVICES));
    expect(trace.spans.map((s) => s.name)).toEqual(
      expect.arrayContaining(['validate-job-and-credits', 'prepare-agent-context', 'settle-credits', 'call-external-agent']),
    );
  });

  it('the trace of a rate_limit job has the retrying_external_agent event', async () => {
    const trace = await poll(async () => {
      const t = await fetchTrace(rateLimitTraceId);
      const hasRetry = t?.spans.some((s) => s.events?.some((e) => e.name === 'retrying_external_agent'));
      return hasRetry ? t : undefined;
    });
    const span = trace.spans.find((s) => s.events?.some((e) => e.name === 'retrying_external_agent'));
    expect(span?.name).toBe('call-external-agent');
  });

  it('core-business logs for the normal job carry trace_id and span_id', async () => {
    const query = `{service_name="core-business"} | trace_id="${normalTraceId}"`;
    const endNs = BigInt(Date.now() + 60_000) * 1_000_000n;
    const startNs = endNs - 30n * 60n * 1_000_000_000n;
    const params = new URLSearchParams({ query, start: String(startNs), end: String(endNs), limit: '100' });

    const streams = await poll(async () => {
      const body = await grafana<{ data: { result: Array<{ stream: Record<string, string>; values: string[][] }> } }>(
        `/api/datasources/proxy/uid/${lokiUid}/loki/api/v1/query_range?${params}`,
      );
      return body.data.result.length > 0 ? body.data.result : undefined;
    });

    const lines = streams.flatMap((s) => s.values.map((v) => v[1] ?? ''));
    expect(lines.some((l) => l.includes('job completed'))).toBe(true);
    for (const stream of streams) {
      expect(stream.stream['trace_id']).toBe(normalTraceId);
      expect(stream.stream['span_id']).toMatch(/^[0-9a-f]{16}$/);
    }
  });
});
