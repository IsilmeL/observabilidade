import { register } from 'node:module';
import { initTelemetry } from '@proto/otel-common';

register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
initTelemetry('external-provider');
