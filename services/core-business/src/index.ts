import { listenPort, startService } from '@proto/service-kit';
import { buildApp, type JobRecord } from './app.js';
import { CreditLedger } from './credit-ledger.js';
import { JobHistory } from './job-history.js';

const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';

const app = buildApp({
  agentAdapterUrl: AGENT_ADAPTER_URL,
  ledger: new CreditLedger(),
  history: new JobHistory<JobRecord>(),
});
await startService(app, listenPort(process.env['PORT'], 3002));
