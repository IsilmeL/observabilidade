import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService, listenPort, readHeader, startService } from './index.js';

describe('createService', () => {
  it('answers GET /health with ok', async () => {
    const app = createService('test-service');
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('runs the route-naming hook before the service’s own hooks and routes', async () => {
    const app = createService('test-service');
    const seen: Array<string | undefined> = [];
    app.addHook('onRequest', async (request) => {
      seen.push(request.routeOptions.url);
    });
    app.get('/items/:id', () => Promise.resolve({ ok: true }));
    const res = await app.inject({ method: 'GET', url: '/items/42' });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual(['/items/:id']);
    await app.close();
  });
});

describe('startService', () => {
  const apps: Array<ReturnType<typeof createService>> = [];
  let blocker: Server | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(apps.splice(0).map((app) => app.close()));
    await new Promise<void>((resolve) => (blocker ? blocker.close(() => resolve()) : resolve()));
    blocker = undefined;
  });

  it('listens on every interface', async () => {
    const app = createService('test-service');
    apps.push(app);
    await startService(app, 0);
    const address = app.server.address() as AddressInfo;
    expect(address.address).toBe('0.0.0.0');
    expect(address.port).toBeGreaterThan(0);
  });

  it('logs and exits with status 1 when the port is taken', async () => {
    blocker = createServer();
    await new Promise<void>((resolve) => blocker?.listen(0, '0.0.0.0', resolve));
    const { port } = blocker.address() as AddressInfo;

    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const app = createService('test-service');
    apps.push(app);
    const logError = vi.spyOn(app.log, 'error');

    await startService(app, port);

    expect(exit).toHaveBeenCalledWith(1);
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ code: 'EADDRINUSE' }), 'failed to start');
  });
});

describe('listenPort', () => {
  it('uses the service default when PORT is not set', () => {
    expect(listenPort(undefined, 3002)).toBe(3002);
  });

  it('uses the service default when PORT is empty', () => {
    expect(listenPort('', 3002)).toBe(3002);
  });

  it('uses PORT when it is set, including 0 for a random port', () => {
    expect(listenPort('4100', 3002)).toBe(4100);
    expect(listenPort('0', 3002)).toBe(0);
  });
});

describe('readHeader', () => {
  const request = (headers: Record<string, string | string[] | undefined>) => ({ headers });

  it('returns a plain value unchanged', () => {
    expect(readHeader(request({ 'x-simulate-scenario': 'timeout' }), 'x-simulate-scenario')).toBe('timeout');
  });

  it('returns undefined for a missing header', () => {
    expect(readHeader(request({}), 'x-simulate-scenario')).toBeUndefined();
  });

  it('returns undefined for an empty value', () => {
    expect(readHeader(request({ 'x-simulate-scenario': '' }), 'x-simulate-scenario')).toBeUndefined();
  });

  it('returns the first value of an array', () => {
    expect(readHeader(request({ 'x-attempt': ['2', '3'] }), 'x-attempt')).toBe('2');
  });

  it('returns undefined for an empty array or an empty first value', () => {
    expect(readHeader(request({ 'x-attempt': [] }), 'x-attempt')).toBeUndefined();
    expect(readHeader(request({ 'x-attempt': ['', '3'] }), 'x-attempt')).toBeUndefined();
  });

  it('keeps the joined string Node.js makes from a repeated header', () => {
    expect(readHeader(request({ 'x-simulate-scenario': 'a, b' }), 'x-simulate-scenario')).toBe('a, b');
  });

  it('matches the header name case-insensitively', () => {
    expect(readHeader(request({ 'x-simulate-scenario': 'timeout' }), 'X-Simulate-Scenario')).toBe('timeout');
  });
});
