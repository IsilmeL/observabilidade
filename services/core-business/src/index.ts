import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const AGENT_ADAPTER_URL = process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003';

const app = buildApp({ agentAdapterUrl: AGENT_ADAPTER_URL });
await startService(app, listenPort(process.env['PORT'], 3002));
