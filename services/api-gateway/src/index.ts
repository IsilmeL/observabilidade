import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const app = await buildApp({
  coreBusinessUrl: process.env['CORE_BUSINESS_URL'] || 'http://core-business:3002',
});
await startService(app, listenPort(process.env['PORT'], 3001));
