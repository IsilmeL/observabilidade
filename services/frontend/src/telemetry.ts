// Browser tracing. Imported first in main.tsx so fetch is patched before any request.
// OpenTelemetry JS v3 merged sdk-trace-web into @opentelemetry/sdk-trace: there is no
// WebTracerProvider or provider.register(); the browser build is picked through each
// package's "#platform" imports map, and globals are registered through the API.
import { context, propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, StackContextManager, TracerProvider } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

// The browser cannot speak gRPC, so it uses the collector's OTLP/HTTP receiver.
const OTLP_TRACES_URL = 'http://localhost:4318/v1/traces';

const provider = new TracerProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: 'agent-portal-frontend' }),
  spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: OTLP_TRACES_URL }) })],
});

trace.setGlobalTracerProvider(provider);
context.setGlobalContextManager(new StackContextManager().enable());
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

registerInstrumentations({
  tracerProvider: provider,
  instrumentations: [
    new FetchInstrumentation({
      // Send traceparent to the gateway so browser and backend spans share one trace.
      propagateTraceHeaderCorsUrls: [/localhost:3001/],
      // Never trace the exporter's own requests to the collector.
      ignoreUrls: [/localhost:4318/],
    }),
  ],
});
