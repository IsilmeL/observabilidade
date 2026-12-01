import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const app = buildApp({
  agentAdapterUrl: process.env['AGENT_ADAPTER_URL'] || 'http://agent-adapter:3003',
});
await startService(app, listenPort(process.env['PORT'], 3002));
