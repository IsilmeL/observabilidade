import { listenPort, startService } from '@proto/service-kit';
import { buildApp } from './app.js';

await startService(buildApp(), listenPort(process.env['PORT'], 3004));
