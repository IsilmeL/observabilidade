import { fastify } from 'fastify';
import { metrics, setHttpRoute, SpanStatusCode, trace } from '@proto/otel-common';
import { createLogger } from '@proto/otel-common/logger';

const SERVICE_NAME = 'agent-adapter';
const PORT = Number.parseInt(process.env['PORT'] ?? '3003', 10);
const EXTERNAL_PROVIDER_URL = process.env['EXTERNAL_PROVIDER_URL'] || 'http://external-provider:3004';
// Each provider attempt takes at most 1100 + 1800 ms (timeout scenario).
const PROVIDER_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 200;
const MAX_ATTEMPTS = 2;
const RETRYABLE_STATUSES = new Set([429, 504]);

const SYSTEM_INSTRUCTIONS = {
  summarizer: 'You are a summarization agent. Produce a concise, faithful summary of the input.',
  'code-reviewer': 'You are a code review agent. Point out bugs, risks and concrete improvements.',
  extractor: 'You are an extraction agent. Return the key entities and facts as structured data.',
} as const;
type AgentType = keyof typeof SYSTEM_INSTRUCTIONS;

interface ExecuteBody {
  jobId: string;
  jobName: string;
  agentType: AgentType;
  inputData: string;
}

interface ProviderRequest {
  task_id: string;
  system_instruction: string;
  user_payload: string;
  max_tokens: number;
}

interface ProviderSuccess {
  task_id: string;
  output: string;
  usage: { tokens_used: number; steps: number };
}

const tracer = trace.getTracer(SERVICE_NAME);
const meter = metrics.getMeter(SERVICE_NAME);
const retriesCounter = meter.createCounter('agent_provider_retries', {
  description: 'Retries of external agent provider calls',
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Exported as a test seam: tests import the module with PORT=0 and drive it with app.inject().
export const app = fastify({ loggerInstance: createLogger(SERVICE_NAME) });

// Name the HTTP server span after the matched route, e.g. "POST /jobs".
app.addHook('onRequest', async (request) => {
  if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
});

app.get('/health', async () => ({ status: 'ok' }));

app.post<{ Body: ExecuteBody }>(
  '/execute',
  {
    schema: {
      body: {
        type: 'object',
        required: ['jobId', 'jobName', 'agentType', 'inputData'],
        properties: {
          jobId: { type: 'string', minLength: 1 },
          jobName: { type: 'string', minLength: 1 },
          agentType: { type: 'string', enum: Object.keys(SYSTEM_INSTRUCTIONS) },
          inputData: { type: 'string' },
        },
      },
    },
  },
  async (request, reply) => {
    const { jobId, agentType } = request.body;
    const scenarioHeader = request.headers['x-simulate-scenario'];
    const scenario = Array.isArray(scenarioHeader) ? scenarioHeader[0] : scenarioHeader;

    const providerRequest = tracer.startActiveSpan('translate-agent-payload', (span) => {
      const payload: ProviderRequest = {
        task_id: jobId,
        system_instruction: SYSTEM_INSTRUCTIONS[agentType],
        user_payload: request.body.inputData,
        max_tokens: 1000,
      };
      span.setAttributes({ 'job.id': jobId, 'job.agent_type': agentType });
      span.end();
      return payload;
    });

    return tracer.startActiveSpan('call-external-agent', async (span) => {
      try {
        let lastStatus: number | null = null;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          span.setAttribute('agent.attempts', attempt);
          const headers: Record<string, string> = {
            'content-type': 'application/json',
            'x-attempt': String(attempt),
          };
          if (scenario) headers['x-simulate-scenario'] = scenario;

          let res: Response;
          try {
            res = await fetch(`${EXTERNAL_PROVIDER_URL}/v1/agent/run`, {
              method: 'POST',
              headers,
              body: JSON.stringify(providerRequest),
              signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
            });
          } catch (err) {
            span.recordException(err as Error);
            span.setStatus({ code: SpanStatusCode.ERROR, message: 'provider unreachable' });
            request.log.error({ err, jobId, attempt }, 'external provider unreachable');
            return reply.code(502).send({ error: 'External provider unreachable', providerStatus: null });
          }

          lastStatus = res.status;
          span.setAttribute('agent.provider.status_code', res.status);

          if (res.ok) {
            const body = (await res.json()) as ProviderSuccess;
            request.log.info({ jobId, attempt, tokensUsed: body.usage.tokens_used }, 'agent executed');
            return reply.code(200).send({
              output: body.output,
              tokensUsed: body.usage.tokens_used,
              steps: body.usage.steps,
            });
          }

          await res.body?.cancel();
          if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_ATTEMPTS) break;

          span.addEvent('retrying_external_agent', { attempt, status: res.status });
          retriesCounter.add(1, { status_code: String(res.status) });
          request.log.warn({ jobId, attempt, status: res.status }, 'retrying external agent');
          await sleep(RETRY_DELAY_MS);
        }

        span.setStatus({ code: SpanStatusCode.ERROR, message: `provider returned ${lastStatus}` });
        request.log.error({ jobId, providerStatus: lastStatus }, 'external agent failed');
        return reply.code(502).send({
          error: `External provider failed with status ${lastStatus}`,
          providerStatus: lastStatus,
        });
      } finally {
        span.end();
      }
    });
  },
);

try {
  await app.listen({ host: '0.0.0.0', port: PORT });
} catch (err) {
  app.log.error(err, 'failed to start');
  process.exit(1);
}
