import { metrics, SpanStatusCode, trace } from '@proto/otel-common';
import { createService, readHeader, type Service } from '@proto/service-kit';
import { callProviderWithRetry, PROVIDER_RETRY_POLICY } from './provider-retry.js';

export const SERVICE_NAME = 'agent-adapter';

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

export interface AppDeps {
  /** Base URL of external-provider, without a trailing slash. */
  externalProviderUrl: string;
}

export function buildApp(deps: AppDeps): Service {
  const app = createService(SERVICE_NAME);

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
      const scenario = readHeader(request, 'x-simulate-scenario');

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
          const result = await callProviderWithRetry(
            { url: `${deps.externalProviderUrl}/v1/agent/run`, body: JSON.stringify(providerRequest), scenario },
            PROVIDER_RETRY_POLICY,
            {
              fetch: (url, init) => fetch(url, init),
              sleep,
              onRetry: (attempt, status) => {
                span.addEvent('retrying_external_agent', { attempt, status });
                retriesCounter.add(1, { status_code: String(status) });
                request.log.warn({ jobId, attempt, status }, 'retrying external agent');
              },
            },
          );
          span.setAttribute('agent.attempts', result.attempts);
          if (result.lastStatus !== null) span.setAttribute('agent.provider.status_code', result.lastStatus);

          if (result.kind === 'unreachable') {
            span.recordException(result.error as Error);
            span.setStatus({ code: SpanStatusCode.ERROR, message: 'provider unreachable' });
            request.log.error({ err: result.error, jobId, attempt: result.attempts }, 'external provider unreachable');
            return reply.code(502).send({ error: 'External provider unreachable', providerStatus: null });
          }
          if (result.kind === 'provider_failed') {
            span.setStatus({ code: SpanStatusCode.ERROR, message: `provider returned ${result.lastStatus}` });
            request.log.error({ jobId, providerStatus: result.lastStatus }, 'external agent failed');
            return reply.code(502).send({
              error: `External provider failed with status ${result.lastStatus}`,
              providerStatus: result.lastStatus,
            });
          }

          const body = (await result.response.json()) as ProviderSuccess;
          request.log.info({ jobId, attempt: result.attempts, tokensUsed: body.usage.tokens_used }, 'agent executed');
          return reply.code(200).send({
            output: body.output,
            tokensUsed: body.usage.tokens_used,
            steps: body.usage.steps,
          });
        } finally {
          span.end();
        }
      });
    },
  );

  return app;
}
