/** @jest-environment node */
import diagnostics from 'node:diagnostics_channel';
import { installAppwriteDiagnostics } from '@/lib/server/appwrite-diagnostics';

const publish = (name: string, message: object) => diagnostics.channel(name).publish(message);
const host = new URL(process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT!).host;
const appwrite = { origin: `https://${host}`, method: 'GET' };

let now = 0;
beforeAll(() => { installAppwriteDiagnostics(); });
beforeEach(() => {
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('logs the phases and Fastly timing of a slow Appwrite response, with ids and queries removed', () => {
  const request = { ...appwrite, path: '/v1/databases/db/collections/users/documents/6989fb0123456789abcd?queries[]=secret' };
  const connectParams = { host }; const socket = {};
  publish('undici:request:create', { request });
  publish('undici:client:beforeConnect', { connectParams });
  now += 40;
  publish('undici:client:connected', { connectParams, socket });
  publish('undici:client:sendHeaders', { request, socket });
  now += 4_960;
  publish('undici:request:headers', { request, response: { statusCode: 200,
    headers: ['X-Served-By', 'cache-sin-1-SIN', 'X-Timer', 'S1,VS0,VE4900', 'X-Appwrite-Backend', 'rust'] } });
  expect(console.warn).toHaveBeenCalledWith('[appwrite-timing] Slow response', {
    method: 'GET', path: '/v1/databases/db/collections/users/documents/{id}', totalMs: 5_000,
    queuedMs: 40, connectMs: 40, waitMs: 4_960, status: 200, fastlyPop: 'cache-sin-1-SIN', fastlyWaitMs: 4_900, backend: 'rust',
  });
});

it('marks a kept-alive socket as reused and reports a request that never got sent', () => {
  const socket = {};
  const first = { ...appwrite, path: '/v1/account' };
  publish('undici:request:create', { request: first });
  publish('undici:client:sendHeaders', { request: first, socket });
  publish('undici:request:headers', { request: first, response: { headers: [] } });
  const second = { ...appwrite, path: '/v1/account' };
  publish('undici:request:create', { request: second });
  publish('undici:client:sendHeaders', { request: second, socket });
  now += 3_000;
  publish('undici:request:headers', { request: second, response: { headers: [] } });
  expect(console.warn).toHaveBeenLastCalledWith('[appwrite-timing] Slow response', expect.objectContaining({ connectMs: 'reused', waitMs: 3_000 }));

  const stuck = { ...appwrite, path: '/v1/account/sessions/current' };
  publish('undici:request:create', { request: stuck });
  now += 5_000;
  publish('undici:request:error', { request: stuck, error: { name: 'TimeoutError' } });
  expect(console.warn).toHaveBeenLastCalledWith('[appwrite-timing] Request failed', expect.objectContaining({
    path: '/v1/account/sessions/current', totalMs: 5_000, sent: false, queuedMs: undefined, error: 'TimeoutError' }));
});

it('ignores fast requests and other hosts', () => {
  const fast = { ...appwrite, path: '/v1/account' };
  publish('undici:request:create', { request: fast });
  now += 500;
  publish('undici:request:headers', { request: fast, response: { headers: [] } });
  const other = { origin: 'https://example.com', path: '/x', method: 'GET' };
  publish('undici:request:create', { request: other });
  now += 9_000;
  publish('undici:request:headers', { request: other, response: { headers: [] } });
  expect(console.warn).not.toHaveBeenCalled();
});
