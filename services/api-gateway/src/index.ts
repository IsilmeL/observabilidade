import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const CORE_BUSINESS_URL = process.env['CORE_BUSINESS_URL'] || 'http://core-business:3002';

const app = await buildApp({ coreBusinessUrl: CORE_BUSINESS_URL });
await startService(app, listenPort(process.env['PORT'], 3001));
