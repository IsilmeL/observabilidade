import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AGENT_TYPES,
  fetchJobs,
  resetCredits,
  SCENARIOS,
  submitJob,
  type AgentType,
  type JobRecord,
  type Scenario,
  type SubmitResult,
} from './api.js';

const GRAFANA_EXPLORE_URL = 'http://localhost:3000/explore';
const REFRESH_INTERVAL_MS = 5000;

// 10 jobs: 5 normal plus at least one of each failure scenario.
const LOAD_TEST_SCENARIOS: Scenario[] = [
  'normal', 'normal', 'normal', 'normal', 'normal',
  'rate_limit', 'rate_limit', 'timeout', 'agent_error', 'agent_error',
];

const SAMPLE_INPUT: Record<AgentType, string> = {
  summarizer: 'Quarterly report: revenue grew 12%, churn fell to 3%, two new regions launched.',
  'code-reviewer': 'function sum(a, b) { return a - b; }',
  extractor: 'Invoice #4821 from ACME Corp, due 2026-12-15, total USD 1,250.00.',
};

type LoadTestSummary = Record<number, number>;

export function App() {
  const [jobName, setJobName] = useState('Demo job');
  const [agentType, setAgentType] = useState<AgentType>('summarizer');
  const [inputData, setInputData] = useState(SAMPLE_INPUT.summarizer);
  const [scenario, setScenario] = useState<Scenario>('normal');

  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<SubmitResult | null>(null);
  const [loadTestRunning, setLoadTestRunning] = useState(false);
  const [loadTestSummary, setLoadTestSummary] = useState<LoadTestSummary | null>(null);

  const [balance, setBalance] = useState<number | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [copiedTraceId, setCopiedTraceId] = useState<string | null>(null);
  const copiedTimer = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchJobs();
      setBalance(data.balance);
      setJobs(data.jobs);
      setHistoryError(null);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [refresh]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setLastResult(null);
    try {
      setLastResult(await submitJob({ jobName, agentType, inputData }, scenario));
    } finally {
      setSubmitting(false);
      void refresh();
    }
  }

  async function handleLoadTest() {
    setLoadTestRunning(true);
    setLoadTestSummary(null);
    try {
      const results = await Promise.all(
        LOAD_TEST_SCENARIOS.map((s, i) => {
          const type = AGENT_TYPES[i % AGENT_TYPES.length] ?? 'summarizer';
          return submitJob(
            { jobName: `Load test #${i + 1} (${s})`, agentType: type, inputData: SAMPLE_INPUT[type] },
            s,
          );
        }),
      );
      const summary: LoadTestSummary = {};
      for (const r of results) summary[r.httpStatus] = (summary[r.httpStatus] ?? 0) + 1;
      setLoadTestSummary(summary);
    } finally {
      setLoadTestRunning(false);
      void refresh();
    }
  }

  async function handleReset() {
    setResetting(true);
    try {
      setBalance(await resetCredits());
      setHistoryError(null);
    } catch (err) {
      setHistoryError(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setResetting(false);
    }
  }

  async function copyTraceId(traceId: string) {
    try {
      await navigator.clipboard.writeText(traceId);
      setCopiedTraceId(traceId);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopiedTraceId(null), 1500);
    } catch {
      setHistoryError('Could not copy to the clipboard');
    }
  }

  function handleAgentTypeChange(value: AgentType) {
    // Swap the sample input only if the user has not edited it.
    if (inputData === SAMPLE_INPUT[agentType]) setInputData(SAMPLE_INPUT[value]);
    setAgentType(value);
  }

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Agent Portal</h1>
          <p className="subtitle">Submit agent jobs and follow them through traces, logs and metrics.</p>
        </div>
        <div className="header-actions">
          <div className="balance" aria-live="polite">
            <span className="balance-label">Credits</span>
            <span className="balance-value">{balance ?? '—'}</span>
          </div>
          <a className="button secondary" href={GRAFANA_EXPLORE_URL} target="_blank" rel="noreferrer">
            Open Grafana Explore ↗
          </a>
        </div>
      </header>

      <main className="grid">
        <section className="card">
          <h2>Submit a job</h2>
          <form className="form" onSubmit={handleSubmit}>
            <label>
              Job name
              <input value={jobName} onChange={(e) => setJobName(e.target.value)} required />
            </label>
            <div className="row">
              <label>
                Agent type
                <select value={agentType} onChange={(e) => handleAgentTypeChange(e.target.value as AgentType)}>
                  {AGENT_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label>
                Test scenario
                <select value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
                  {SCENARIOS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Input data
              <textarea rows={4} value={inputData} onChange={(e) => setInputData(e.target.value)} />
            </label>
            <button className="button primary" type="submit" disabled={submitting}>
              {submitting ? 'Running…' : 'Submit job'}
            </button>
          </form>
          {lastResult && <ResultPanel result={lastResult} />}
        </section>

        <section className="card">
          <h2>Tools</h2>
          <div className="tool">
            <button type="button" className="button primary" onClick={handleLoadTest} disabled={loadTestRunning}>
              {loadTestRunning ? 'Running load test…' : 'Load test (10 mixed jobs)'}
            </button>
            <p className="hint">
              Sends 10 jobs in parallel: 5 normal, 2 rate_limit, 1 timeout and 2 agent_error.
            </p>
            {loadTestSummary && (
              <p className="summary">
                {Object.entries(loadTestSummary)
                  .map(([status, count]) => `${count} × HTTP ${status === '0' ? 'network error' : status}`)
                  .join(' · ')}
              </p>
            )}
          </div>
          <div className="tool">
            <button type="button" className="button secondary" onClick={handleReset} disabled={resetting}>
              {resetting ? 'Resetting…' : 'Reset credits'}
            </button>
            <p className="hint">Sets the balance back to 1000. Jobs need at least 50 credits.</p>
          </div>
        </section>

        <section className="card wide">
          <div className="card-title">
            <h2>Recent jobs</h2>
            <span className="hint">Refreshes every 5 s · click a trace ID to copy it</span>
          </div>
          {historyError && <p className="error">Could not load history: {historyError}</p>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Job name</th>
                  <th>Agent type</th>
                  <th className="num">Credits</th>
                  <th className="num">Duration</th>
                  <th>Trace ID</th>
                </tr>
              </thead>
              <tbody>
                {jobs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="empty">No jobs yet.</td>
                  </tr>
                )}
                {jobs.map((job) => (
                  <tr key={job.jobId} title={job.error}>
                    <td>
                      <span className={`badge ${job.status === 'COMPLETED' ? 'ok' : 'fail'}`}>{job.status}</span>
                    </td>
                    <td>{job.jobName}</td>
                    <td>{job.agentType}</td>
                    <td className="num">{job.creditsConsumed}</td>
                    <td className="num">{(job.durationMs / 1000).toFixed(2)} s</td>
                    <td>
                      <button type="button" className="trace" onClick={() => void copyTraceId(job.traceId)}>
                        {copiedTraceId === job.traceId ? 'Copied!' : job.traceId}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}

function ResultPanel({ result }: { result: SubmitResult }) {
  const { httpStatus, job, error } = result;
  const ok = job?.status === 'COMPLETED';
  return (
    <div className={`result ${ok ? 'ok' : 'fail'}`} role="status">
      <div className="result-head">
        <strong>{httpStatus === 0 ? 'Network error' : `HTTP ${httpStatus}`}</strong>
        {job && <span className={`badge ${ok ? 'ok' : 'fail'}`}>{job.status}</span>}
      </div>
      {job ? (
        <dl>
          <dt>Credits consumed</dt>
          <dd>{job.creditsConsumed}</dd>
          <dt>Duration</dt>
          <dd>{(job.durationMs / 1000).toFixed(2)} s</dd>
          {job.error && (
            <>
              <dt>Error</dt>
              <dd>{job.error}</dd>
            </>
          )}
          <dt>Trace ID</dt>
          <dd className="mono">{job.traceId}</dd>
        </dl>
      ) : (
        <p>{error}</p>
      )}
    </div>
  );
}
