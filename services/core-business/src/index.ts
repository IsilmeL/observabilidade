import { randomUUID } from 'node:crypto';
import { fastify } from 'fastify';
import { metrics, setHttpRoute, SpanStatusCode, trace } from '@proto/otel-common';
import { createLogger } from '@proto/otel-common/logger';

const SERVICE_NAME = 'core-business';
const PORT = Number.parseInt(process.env['PORT'] ?? '3002', 10);
const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';
// The adapter can take ~6 s in the timeout scenario (two provider attempts plus the retry delay).
const ADAPTER_TIMEOUT_MS = 10_000;
const INITIAL_BALANCE = 1000;
const MIN_BALANCE = 50;
const HISTORY_SIZE = 50;
const AGENT_TYPES = ['summarizer', 'code-reviewer', 'extractor'] as const;

type AgentType = (typeof AGENT_TYPES)[number];
type JobStatus = 'COMPLETED' | 'FAILED';

interface JobBody {
  jobName: string;
  agentType: string;
  inputData: string;
}

interface JobRecord {
  jobId: string;
  jobName: string;
  agentType: AgentType;
  status: JobStatus;
  creditsConsumed: number;
  traceId: string;
  createdAt: string;
  durationMs: number;
  error?: string;
}

interface AdapterSuccess {
  output: string;
  tokensUsed: number;
  steps: number;
}

class JobFailedError extends Error {}

const tracer = trace.getTracer(SERVICE_NAME);
const meter = metrics.getMeter(SERVICE_NAME);
const jobsCounter = meter.createCounter('agent_jobs', { description: 'Agent jobs by type and final status' });
const tokensCounter = meter.createCounter('agent_tokens_consumed', { description: 'Tokens consumed by agent jobs' });
// Buckets from 10 ms to 10 s: jobs take ~0.3 s normally and up to ~6 s in the timeout scenario.
const DURATION_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10_000];
const durationHistogram = meter.createHistogram('agent_job_duration', {
  description: 'End-to-end agent job duration',
  unit: 'ms',
  advice: { explicitBucketBoundaries: DURATION_BUCKETS_MS },
});

let balance = INITIAL_BALANCE;
const history: JobRecord[] = [];

const isAgentType = (value: string): value is AgentType => (AGENT_TYPES as readonly string[]).includes(value);

function recordJob(job: JobRecord): void {
  history.unshift(job);
  if (history.length > HISTORY_SIZE) history.length = HISTORY_SIZE;
}

// Exported as a test seam: tests import the module with PORT=0 and drive it with app.inject().
export const app = fastify({ loggerInstance: createLogger(SERVICE_NAME) });

// Name the HTTP server span after the matched route, e.g. "POST /jobs".
app.addHook('onRequest', async (request) => {
  if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
});

app.get('/health', async () => ({ status: 'ok' }));

app.get('/jobs', async () => ({ balance, jobs: history }));

app.post('/credits/reset', async (request) => {
  balance = INITIAL_BALANCE;
  request.log.info({ balance }, 'credits reset');
  return { balance };
});

app.post<{ Body: JobBody }>(
  '/jobs',
  {
    schema: {
      body: {
        type: 'object',
        required: ['jobName', 'agentType', 'inputData'],
        properties: {
          jobName: { type: 'string', minLength: 1 },
          agentType: { type: 'string' },
          inputData: { type: 'string' },
        },
      },
    },
  },
  async (request, reply) => {
    const startedAt = performance.now();
    const jobId = randomUUID();
    const { jobName, inputData } = request.body;
    const traceId = trace.getActiveSpan()?.spanContext().traceId ?? '';
    const scenarioHeader = request.headers['x-simulate-scenario'];
    const scenario = Array.isArray(scenarioHeader) ? scenarioHeader[0] : scenarioHeader;

    // 1. validate-job-and-credits
    const rejection = tracer.startActiveSpan('validate-job-and-credits', (span) => {
      try {
        span.setAttributes({ 'job.id': jobId, 'credits.balance': balance });
        if (!isAgentType(request.body.agentType)) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'unknown agentType' });
          return { code: 400, error: `Unknown agentType '${request.body.agentType}'` };
        }
        if (balance < MIN_BALANCE) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'insufficient credits' });
          return { code: 422, error: `Insufficient credits: ${balance} available, ${MIN_BALANCE} required` };
        }
        return null;
      } finally {
        span.end();
      }
    });
    if (rejection) {
      request.log.warn({ jobId, jobName, reason: rejection.error }, 'job rejected');
      return reply.code(rejection.code).send({ error: rejection.error, traceId });
    }
    const agentType = request.body.agentType as AgentType;

    // 2. prepare-agent-context
    const outcome = await tracer.startActiveSpan('prepare-agent-context', async (span) => {
      span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (scenario) headers['x-simulate-scenario'] = scenario;
        const res = await fetch(`${AGENT_ADAPTER_URL}/execute`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jobId, jobName, agentType, inputData }),
          signal: AbortSignal.timeout(ADAPTER_TIMEOUT_MS),
        });
        const body = (await res.json()) as AdapterSuccess | { error?: string };
        if (!res.ok) {
          const message = 'error' in body && body.error ? body.error : `Agent adapter returned ${res.status}`;
          return { ok: false as const, error: new JobFailedError(message) };
        }
        return { ok: true as const, result: body as AdapterSuccess };
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err : new Error(String(err)) };
      } finally {
        span.end();
      }
    });

    // 3. settle-credits
    const job = tracer.startActiveSpan('settle-credits', (span) => {
      try {
        const base = { jobId, jobName, agentType, traceId, createdAt: new Date().toISOString() };
        // Job identity lives on spans only (traces), never on metric labels.
        span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
        if (outcome.ok) {
          // Concurrent jobs can pass validation together, so never take more than is left.
          const cost = Math.ceil(outcome.result.tokensUsed / 10);
          const creditsConsumed = Math.min(cost, balance);
          balance -= creditsConsumed;
          tokensCounter.add(outcome.result.tokensUsed, { agent_type: agentType });
          span.setAttributes({
            'job.status': 'COMPLETED',
            'job.tokens_used': outcome.result.tokensUsed,
            'credits.consumed': creditsConsumed,
            'credits.balance': balance,
          });
          return { ...base, status: 'COMPLETED' as const, creditsConsumed };
        }
        span.setAttributes({ 'job.status': 'FAILED', 'credits.consumed': 0, 'credits.balance': balance });
        span.recordException(outcome.error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.error.message });
        return { ...base, status: 'FAILED' as const, creditsConsumed: 0, error: outcome.error.message };
      } finally {
        span.end();
      }
    });

    const durationMs = Math.round(performance.now() - startedAt);
    const record: JobRecord = { ...job, durationMs };
    recordJob(record);
    jobsCounter.add(1, { agent_type: agentType, status: record.status });
    durationHistogram.record(durationMs, { agent_type: agentType });

    if (record.status === 'COMPLETED') {
      request.log.info({ jobId, agentType, creditsConsumed: record.creditsConsumed, balance }, 'job completed');
      return reply.code(201).send(record);
    }
    request.log.error({ jobId, agentType, error: record.error }, 'job failed');
    return reply.code(502).send(record);
  },
);

try {
  await app.listen({ host: '0.0.0.0', port: PORT });
} catch (err) {
  app.log.error(err, 'failed to start');
  process.exit(1);
}
