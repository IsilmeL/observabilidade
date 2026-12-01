import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

const EXTERNAL_PROVIDER_URL = process.env['EXTERNAL_PROVIDER_URL'] || 'http://external-provider:3004';

const app = buildApp({ externalProviderUrl: EXTERNAL_PROVIDER_URL });
await startService(app, listenPort(process.env['PORT'], 3003));
