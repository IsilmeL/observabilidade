import { fastify } from 'fastify';
import { setHttpRoute } from '@proto/otel-common';
import { createLogger } from '@proto/otel-common/logger';

const SERVICE_NAME = 'external-provider';
const PORT = Number.parseInt(process.env['PORT'] ?? '3004', 10);

interface AgentRunBody {
  task_id: string;
  system_instruction: string;
  user_payload: string;
  max_tokens: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const randomInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// Exported as a test seam: tests import the module with PORT=0 and drive it with app.inject().
export const app = fastify({ loggerInstance: createLogger(SERVICE_NAME) });

// Name the HTTP server span after the matched route, e.g. "POST /jobs".
app.addHook('onRequest', async (request) => {
  if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
});

app.get('/health', async () => ({ status: 'ok' }));

app.post<{ Body: AgentRunBody }>(
  '/v1/agent/run',
  {
    schema: {
      body: {
        type: 'object',
        required: ['task_id', 'system_instruction', 'user_payload', 'max_tokens'],
        properties: {
          task_id: { type: 'string', minLength: 1 },
          system_instruction: { type: 'string' },
          user_payload: { type: 'string' },
          max_tokens: { type: 'integer', minimum: 1 },
        },
      },
    },
  },
  async (request, reply) => {
    const { task_id } = request.body;
    const scenario = headerValue(request.headers['x-simulate-scenario']);
    const attempt = Number.parseInt(headerValue(request.headers['x-attempt']) ?? '1', 10) || 1;

    await sleep(randomInt(250, 1100));

    if (scenario === 'rate_limit' && attempt === 1) {
      request.log.warn({ task_id, attempt }, 'simulated rate limit');
      return reply.code(429).send({ error: 'rate_limited', message: 'Too many requests' });
    }
    if (scenario === 'timeout') {
      await sleep(1800);
      request.log.warn({ task_id, attempt }, 'simulated upstream timeout');
      return reply.code(504).send({ error: 'timeout', message: 'Agent execution timed out' });
    }
    if (scenario === 'agent_error') {
      request.log.error({ task_id, attempt }, 'simulated agent error');
      return reply.code(500).send({ error: 'agent_error', message: 'Agent execution failed' });
    }

    const tokensUsed = randomInt(120, 850);
    request.log.info({ task_id, attempt, tokens_used: tokensUsed }, 'agent run completed');
    return reply.code(200).send({
      task_id,
      output: 'Análise concluída para ' + task_id,
      usage: { tokens_used: tokensUsed, steps: 3 },
    });
  },
);

try {
  await app.listen({ host: '0.0.0.0', port: PORT });
} catch (err) {
  app.log.error(err, 'failed to start');
  process.exit(1);
}
