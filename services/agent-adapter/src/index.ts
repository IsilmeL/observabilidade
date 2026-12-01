import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const app = buildApp({
  externalProviderUrl: process.env['EXTERNAL_PROVIDER_URL'] || 'http://external-provider:3004',
});
await startService(app, listenPort(process.env['PORT'], 3003));
