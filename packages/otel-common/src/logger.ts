// Kept separate from the main entry point so that importing initTelemetry never loads pino.
// Trace correlation and OTLP export are added by PinoInstrumentation in initTelemetry.
import { pino, type Logger } from 'pino';

export type { Logger } from 'pino';

export function createLogger(serviceName: string): Logger {
  return pino({
    name: serviceName,
    level: process.env['LOG_LEVEL'] ?? 'info',
  });
}
