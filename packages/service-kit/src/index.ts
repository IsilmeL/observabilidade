// Shared Fastify setup for the backend services: app creation, the /health route, startup and
// header reading. It loads fastify and pino, so instrumentation.ts must never import it
// (enforced by the noRestrictedImports rule in biome.json).
import {
  fastify,
  type FastifyInstance,
  type FastifyRequest,
  type RawReplyDefaultExpression,
  type RawRequestDefaultExpression,
  type RawServerDefault,
} from 'fastify';
import { setHttpRoute } from '@proto/otel-common';
import { createLogger, type Logger } from '@proto/otel-common/logger';

/** A Fastify app whose logger is the service's pino logger. */
export type Service = FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, Logger>;

/**
 * A Fastify app with the service's pino logger, the hook that names the HTTP server span after
 * the matched route, and GET /health.
 */
export function createService(serviceName: string): Service {
  const app: Service = fastify({ loggerInstance: createLogger(serviceName) });

  // Name the HTTP server span after the matched route, e.g. "POST /jobs".
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.url) setHttpRoute(request.routeOptions.url);
  });

  app.get('/health', () => Promise.resolve({ status: 'ok' }));

  return app;
}

/** Listens on every interface, or logs the error and exits with status 1. */
export async function startService(app: Service, port: number): Promise<void> {
  try {
    await app.listen({ host: '0.0.0.0', port });
  } catch (err) {
    app.log.error(err, 'failed to start');
    process.exit(1);
  }
}

/**
 * The port a service listens on: the PORT environment value when set, otherwise the service's
 * fixed default.
 */
export function listenPort(value: string | undefined, defaultPort: number): number {
  return value ? Number.parseInt(value, 10) : defaultPort;
}

/**
 * A request header as one non-empty string, or undefined when it is missing or empty.
 * Node.js already joins repeated custom headers into one string ("a, b"); for the few headers it
 * keeps as an array, the first value is used.
 */
export function readHeader(request: Pick<FastifyRequest, 'headers'>, name: string): string | undefined {
  const raw = request.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === '' ? undefined : value;
}
