import { createService, readHeader, type Service } from '@proto/service-kit';

export const SERVICE_NAME = 'external-provider';

interface AgentRunBody {
  task_id: string;
  system_instruction: string;
  user_payload: string;
  max_tokens: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const randomInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;

export function buildApp(): Service {
  const app = createService(SERVICE_NAME);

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
      const scenario = readHeader(request, 'x-simulate-scenario');
      const attempt = Number.parseInt(readHeader(request, 'x-attempt') ?? '1', 10) || 1;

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

  return app;
}
