// Shared helpers for the e2e suite. It runs against a live stack (npm run stack:backend, or the CI job).
export const GATEWAY_URL = process.env['GATEWAY_URL'] ?? 'http://localhost:3001';
export const GRAFANA_URL = process.env['GRAFANA_URL'] ?? 'http://localhost:3000';
export const API_KEY = process.env['E2E_API_KEY'] ?? 'e2e-key';

export interface JobRecord {
  jobId: string;
  jobName: string;
  agentType: string;
  status: 'COMPLETED' | 'FAILED';
  creditsConsumed: number;
  traceId: string;
  createdAt: string;
  durationMs: number;
  error?: string;
}

export interface Timed<T> {
  status: number;
  body: T;
  elapsedMs: number;
}

export async function gateway<T = unknown>(
  method: 'GET' | 'POST',
  path: string,
  options: { body?: unknown; scenario?: string; apiKey?: string | null } = {},
): Promise<Timed<T>> {
  const headers: Record<string, string> = {};
  const apiKey = options.apiKey === undefined ? API_KEY : options.apiKey;
  if (apiKey !== null) headers['x-api-key'] = apiKey;
  if (options.scenario) headers['x-simulate-scenario'] = options.scenario;
  if (options.body !== undefined) headers['content-type'] = 'application/json';

  const startedAt = performance.now();
  const res = await fetch(`${GATEWAY_URL}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const body = (await res.json()) as T;
  return { status: res.status, body, elapsedMs: performance.now() - startedAt };
}

export function submitJob(scenario: string, agentType = 'summarizer') {
  return gateway<JobRecord>('POST', '/api/jobs', {
    scenario,
    body: { jobName: `e2e ${scenario}`, agentType, inputData: 'e2e characterization test' },
  });
}

export async function balance(): Promise<number> {
  const res = await gateway<{ balance: number }>('GET', '/api/jobs');
  return res.body.balance;
}

/** Calls fn until it returns a value, or fails after timeoutMs with the last error. */
export async function poll<T>(fn: () => Promise<T | undefined>, timeoutMs = 60_000, intervalMs = 2_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`gave up after ${timeoutMs} ms${lastError ? `: ${String(lastError)}` : ''}`);
}
