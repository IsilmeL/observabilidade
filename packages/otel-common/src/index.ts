// Telemetry setup, loaded through `node --import` before the application.
// This entry point must never import pino or fastify, directly or transitively:
// they must load only after the instrumentations below have been registered.
import { context as otelContext } from '@opentelemetry/api';
import { getRPCMetadata, RPCType } from '@opentelemetry/core';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

export {
  context,
  metrics,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
export type {
  Attributes,
  Counter,
  Histogram,
  Meter,
  Span,
  Tracer,
} from '@opentelemetry/api';

/** gRPC endpoints have no path; the http:// scheme means no TLS. */
const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4317';
const METRIC_EXPORT_INTERVAL_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 5000;
const HEALTH_PATH = '/health';

let sdk: NodeSDK | undefined;

/**
 * Names the current HTTP server span after the matched route (e.g. "POST /api/jobs")
 * and sets its http.route attribute. Call it from the framework's request hook;
 * without it the span is named only after the method ("POST").
 */
export function setHttpRoute(route: string): void {
  const rpcMetadata = getRPCMetadata(otelContext.active());
  if (rpcMetadata?.type === RPCType.HTTP) rpcMetadata.route = route;
}

/**
 * The port a service listens on: the PORT environment value when set (tests use 0 for a random port),
 * otherwise the service's fixed default.
 */
export function listenPort(value: string | undefined, defaultPort: number): number {
  return value ? Number.parseInt(value, 10) : defaultPort;
}

export function initTelemetry(serviceName: string): void {
  if (sdk) return;

  const url = process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] || DEFAULT_OTLP_ENDPOINT;

  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName }),
    traceExporter: new OTLPTraceExporter({ url }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url }),
        exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
      }),
    ],
    logRecordProcessors: [
      new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url }) }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => req.url === HEALTH_PATH,
      }),
      // Required for native fetch to create client spans and propagate traceparent.
      new UndiciInstrumentation(),
      // Defaults keep both log correlation (trace_id/span_id) and log sending to OTLP enabled.
      new PinoInstrumentation(),
      // Node.js runtime metrics: V8 heap vs. its limit, event-loop delay/utilization, GC.
      new RuntimeNodeInstrumentation(),
      // No Fastify instrumentation: @fastify/otel adds a duplicate "request" span plus one span
      // per hook and handler. The HTTP server span is enough; services name it with setHttpRoute.
    ],
  });

  sdk.start();

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    const timeout = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
    timeout.unref();
    try {
      await sdk?.shutdown();
    } catch (err) {
      console.error(`[otel] shutdown after ${signal} failed`, err);
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGTERM', (signal) => void shutdown(signal));
  process.once('SIGINT', (signal) => void shutdown(signal));
}
