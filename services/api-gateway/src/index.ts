import cors from '@fastify/cors';
import { fastify, type FastifyReply, type FastifyRequest } from 'fastify';
import { setHttpRoute } from '@proto/otel-common';
import { createLogger } from '@proto/otel-common/logger';

const SERVICE_NAME = 'api-gateway';
const PORT = Number.parseInt(process.env['PORT'] ?? '3001', 10);
const CORE_BUSINESS_URL = process.env['CORE_BUSINESS_URL'] || 'http://core-business:3002';
// core-business can take ~6 s in the timeout scenario, waiting on the adapter's retry.
const UPSTREAM_TIMEOUT_MS = 12_000;
const RATE_LIMIT_PER_SECOND = 20;
const RATE_WINDOW_MS = 1000;

const rateWindows = new Map<string, { windowStart: number; count: number }>();

function isRateLimited(apiKey: string, now: number): boolean {
  const current = rateWindows.get(apiKey);
  if (!current || now - current.windowStart >= RATE_WINDOW_MS) {
    rateWindows.set(apiKey, { windowStart: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > RATE_LIMIT_PER_SECOND;
}

// Drop stale windows so the map cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [key, window] of rateWindows) {
    if (now - window.windowStart >= RATE_WINDOW_MS) rateWindows.delete(key);
  }
}, 10_000).unref();

// Exported as a test seam: tests import the module with PORT=0 and drive it with app.inject().
export const app = fastify({ loggerInstance: createLogger(SERVICE_NAME) });

// Name the HTTP server span after the matched route, e.g. "POST /jobs".
app.addHook('onRequest', async (request) => {
  if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
});

await app.register(cors, {
  origin: 'http://localhost:5173',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['content-type', 'x-api-key', 'x-simulate-scenario', 'traceparent', 'tracestate'],
});

app.addHook('onRequest', async (request, reply) => {
  if (!request.url.startsWith('/api/') || request.method === 'OPTIONS') return;

  const apiKey = request.headers['x-api-key'];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    return reply.code(401).send({ error: 'Missing x-api-key header' });
  }
  if (isRateLimited(apiKey, Date.now())) {
    request.log.warn('rate limit exceeded');
    return reply.code(429).send({ error: `Rate limit exceeded: ${RATE_LIMIT_PER_SECOND} requests per second` });
  }
});

async function forward(request: FastifyRequest, reply: FastifyReply, method: 'GET' | 'POST', path: string) {
  const headers: Record<string, string> = {};
  const scenario = request.headers['x-simulate-scenario'];
  if (typeof scenario === 'string' && scenario !== '') headers['x-simulate-scenario'] = scenario;

  let body: string | undefined;
  if (method === 'POST' && request.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(request.body);
  }

  try {
    const res = await fetch(`${CORE_BUSINESS_URL}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const contentType = res.headers.get('content-type') ?? 'application/json';
    return reply.code(res.status).type(contentType).send(await res.text());
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    request.log.error({ err, path }, 'core-business request failed');
    return reply
      .code(timedOut ? 504 : 502)
      .send({ error: timedOut ? 'core-business timed out' : 'core-business unreachable' });
  }
}

app.get('/health', async () => ({ status: 'ok' }));

app.post('/api/jobs', (request, reply) => forward(request, reply, 'POST', '/jobs'));
app.get('/api/jobs', (request, reply) => forward(request, reply, 'GET', '/jobs'));
app.post('/api/credits/reset', (request, reply) => forward(request, reply, 'POST', '/credits/reset'));

try {
  await app.listen({ host: '0.0.0.0', port: PORT });
} catch (err) {
  app.log.error(err, 'failed to start');
  process.exit(1);
}
