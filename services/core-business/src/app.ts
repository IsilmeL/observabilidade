import { randomUUID } from 'node:crypto';
import { metrics, SpanStatusCode, trace } from '@proto/otel-common';
import { createService, readHeader, type Service } from '@proto/service-kit';
import { CreditLedger } from './credit-ledger.js';
import { JobHistory } from './job-history.js';

export const SERVICE_NAME = 'core-business';
// The adapter can take ~6 s in the timeout scenario (two provider attempts plus the retry delay).
const ADAPTER_TIMEOUT_MS = 10_000;
const MIN_BALANCE = 50;
const AGENT_TYPES = ['summarizer', 'code-reviewer', 'extractor'] as const;

type AgentType = (typeof AGENT_TYPES)[number];
type JobStatus = 'COMPLETED' | 'FAILED';

interface JobBody {
  jobName: string;
  agentType: string;
  inputData: string;
}

export interface JobRecord {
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

export interface AppDeps {
  /** Base URL of agent-adapter, without a trailing slash. */
  agentAdapterUrl: string;
  /** How long to wait for agent-adapter before failing the job (default ADAPTER_TIMEOUT_MS). */
  adapterTimeoutMs?: number;
  /** The credit balance (default: a new ledger with the initial balance). */
  ledger?: CreditLedger;
  /** The recent jobs that GET /jobs lists (default: a new, empty history). */
  history?: JobHistory<JobRecord>;
}

/** What identifies a job on its spans, its record and its log lines. */
interface JobContext {
  jobId: string;
  jobName: string;
  agentType: AgentType;
  traceId: string;
}

interface Rejection {
  code: 400 | 422;
  error: string;
}

type AdapterOutcome = { ok: true; result: AdapterSuccess } | { ok: false; error: Error };

type SettledJob = Omit<JobRecord, 'durationMs'>;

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

const isAgentType = (value: string): value is AgentType => (AGENT_TYPES as readonly string[]).includes(value);

/** Credits a job costs: one per started block of 10 tokens. */
export function creditCost(tokensUsed: number): number {
  return Math.ceil(tokensUsed / 10);
}

/** Checks the agent type and the minimum balance. Returns why the job is rejected, or null. */
function validateJob(ledger: CreditLedger, jobId: string, agentType: string): Rejection | null {
  return tracer.startActiveSpan('validate-job-and-credits', (span): Rejection | null => {
    try {
      const { balance } = ledger;
      span.setAttributes({ 'job.id': jobId, 'credits.balance': balance });
      if (!isAgentType(agentType)) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'unknown agentType' });
        return { code: 400, error: `Unknown agentType '${agentType}'` };
      }
      if (!ledger.canStart(MIN_BALANCE)) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'insufficient credits' });
        return { code: 422, error: `Insufficient credits: ${balance} available, ${MIN_BALANCE} required` };
      }
      return null;
    } finally {
      span.end();
    }
  });
}

/** Sends the job to agent-adapter. Never throws: a failed call is returned as the outcome's error. */
function callAgentAdapter(
  deps: AppDeps,
  job: JobContext,
  inputData: string,
  scenario: string | undefined,
): Promise<AdapterOutcome> {
  const { jobId, jobName, agentType } = job;
  return tracer.startActiveSpan('call-agent-adapter', async (span): Promise<AdapterOutcome> => {
    span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (scenario) headers['x-simulate-scenario'] = scenario;
      const res = await fetch(`${deps.agentAdapterUrl}/execute`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jobId, jobName, agentType, inputData }),
        signal: AbortSignal.timeout(deps.adapterTimeoutMs ?? ADAPTER_TIMEOUT_MS),
      });
      const body = (await res.json()) as AdapterSuccess | { error?: string };
      if (!res.ok) {
        const message = 'error' in body && body.error ? body.error : `Agent adapter returned ${res.status}`;
        return { ok: false, error: new JobFailedError(message) };
      }
      return { ok: true, result: body as AdapterSuccess };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
    } finally {
      span.end();
    }
  });
}

/** Charges a completed job (never more than the balance) and builds its record. A failed job costs nothing. */
function settleCredits(ledger: CreditLedger, job: JobContext, outcome: AdapterOutcome): SettledJob {
  const { jobId, jobName, agentType, traceId } = job;
  return tracer.startActiveSpan('settle-credits', (span): SettledJob => {
    try {
      const base = { jobId, jobName, agentType, traceId, createdAt: new Date().toISOString() };
      // Job identity lives on spans only (traces), never on metric labels.
      span.setAttributes({ 'job.id': jobId, 'job.name': jobName, 'job.agent_type': agentType });
      if (outcome.ok) {
        // Concurrent jobs can pass validation together, so never take more than is left.
        const creditsConsumed = ledger.charge(creditCost(outcome.result.tokensUsed));
        tokensCounter.add(outcome.result.tokensUsed, { agent_type: agentType });
        span.setAttributes({
          'job.status': 'COMPLETED',
          'job.tokens_used': outcome.result.tokensUsed,
          'credits.consumed': creditsConsumed,
          'credits.balance': ledger.balance,
        });
        return { ...base, status: 'COMPLETED', creditsConsumed };
      }
      span.setAttributes({ 'job.status': 'FAILED', 'credits.consumed': 0, 'credits.balance': ledger.balance });
      span.recordException(outcome.error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.error.message });
      return { ...base, status: 'FAILED', creditsConsumed: 0, error: outcome.error.message };
    } finally {
      span.end();
    }
  });
}

/** Adds the finished job to the history (newest first, capped) and to the job metrics. */
function recordOutcome(history: JobHistory<JobRecord>, job: SettledJob, durationMs: number): JobRecord {
  const record: JobRecord = { ...job, durationMs };
  history.add(record);
  jobsCounter.add(1, { agent_type: record.agentType, status: record.status });
  durationHistogram.record(durationMs, { agent_type: record.agentType });
  return record;
}

export function buildApp(deps: AppDeps): Service {
  const app = createService(SERVICE_NAME);
  const ledger = deps.ledger ?? new CreditLedger();
  const history = deps.history ?? new JobHistory<JobRecord>();

  app.get('/jobs', () => Promise.resolve({ balance: ledger.balance, jobs: history.list() }));

  app.post('/credits/reset', (request) => {
    const balance = ledger.reset();
    request.log.info({ balance }, 'credits reset');
    return Promise.resolve({ balance });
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
      const { jobName, agentType, inputData } = request.body;
      const traceId = trace.getActiveSpan()?.spanContext().traceId ?? '';
      const scenario = readHeader(request, 'x-simulate-scenario');

      const rejection = validateJob(ledger, jobId, agentType);
      if (rejection) {
        request.log.warn({ jobId, jobName, reason: rejection.error }, 'job rejected');
        return reply.code(rejection.code).send({ error: rejection.error, traceId });
      }
      const job: JobContext = { jobId, jobName, agentType: agentType as AgentType, traceId };

      const outcome = await callAgentAdapter(deps, job, inputData, scenario);
      const settled = settleCredits(ledger, job, outcome);
      const record = recordOutcome(history, settled, Math.round(performance.now() - startedAt));

      if (record.status === 'COMPLETED') {
        request.log.info({ jobId, agentType, creditsConsumed: record.creditsConsumed, balance: ledger.balance }, 'job completed');
        return reply.code(201).send(record);
      }
      request.log.error({ jobId, agentType, error: record.error }, 'job failed');
      return reply.code(502).send(record);
    },
  );

  return app;
}
