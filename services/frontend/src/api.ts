const API_BASE_URL = 'http://localhost:3001';
const API_KEY = 'dev-key';

export const AGENT_TYPES = ['summarizer', 'code-reviewer', 'extractor'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];

export const SCENARIOS = ['normal', 'rate_limit', 'timeout', 'agent_error'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface JobRecord {
  jobId: string;
  jobName: string;
  agentType: AgentType;
  status: 'COMPLETED' | 'FAILED';
  creditsConsumed: number;
  traceId: string;
  createdAt: string;
  durationMs: number;
  error?: string;
}

export interface JobInput {
  jobName: string;
  agentType: AgentType;
  inputData: string;
}

export interface JobsResponse {
  balance: number;
  jobs: JobRecord[];
}

/** Result of a job submission: the HTTP status, plus the job record or an error message. */
export interface SubmitResult {
  httpStatus: number;
  job?: JobRecord;
  error?: string;
  traceId?: string;
}

async function request(method: 'GET' | 'POST', path: string, body?: unknown, scenario?: Scenario) {
  const headers: Record<string, string> = { 'x-api-key': API_KEY };
  // Only set content-type when there is a body: Fastify rejects an empty JSON body.
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (scenario && scenario !== 'normal') headers['x-simulate-scenario'] = scenario;

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = { error: text };
  }
  return { status: res.status, data };
}

function isJobRecord(value: unknown): value is JobRecord {
  return typeof value === 'object' && value !== null && 'jobId' in value && 'status' in value;
}

export async function submitJob(input: JobInput, scenario: Scenario): Promise<SubmitResult> {
  try {
    const { status, data } = await request('POST', '/api/jobs', input, scenario);
    if (isJobRecord(data)) return { httpStatus: status, job: data, traceId: data.traceId };
    const body = (data ?? {}) as { error?: string; traceId?: string };
    return { httpStatus: status, error: body.error ?? `HTTP ${status}`, traceId: body.traceId };
  } catch (err) {
    return { httpStatus: 0, error: `Network error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function fetchJobs(): Promise<JobsResponse> {
  const { status, data } = await request('GET', '/api/jobs');
  if (status !== 200) {
    const message = (data as { error?: string } | undefined)?.error ?? `HTTP ${status}`;
    throw new Error(message);
  }
  return data as JobsResponse;
}

export async function resetCredits(): Promise<number> {
  const { status, data } = await request('POST', '/api/credits/reset');
  if (status !== 200) {
    const message = (data as { error?: string } | undefined)?.error ?? `HTTP ${status}`;
    throw new Error(message);
  }
  return (data as { balance: number }).balance;
}
