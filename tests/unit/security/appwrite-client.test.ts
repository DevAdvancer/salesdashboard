/** @jest-environment node */
const mockSuperCall = jest.fn();
jest.mock('node-appwrite', () => ({ Client: class {
  config = { selfSigned: false };
  headers: Record<string, string> = {};
  call(...args: unknown[]) { return mockSuperCall.apply(this, args); }
  prepareRequest(method: string, url: URL) {
    return { uri: url.toString(), options: { method, headers: { ...this.headers }, dispatcher: { sdk: true }, agent: { sdk: true } } };
  }
} }));
import { Agent } from 'undici';
import { ServerAppwriteClient } from '@/lib/server/appwrite-client';

it('uses one shared Appwrite pool while keeping credentials on each fresh request', () => {
  const one = new ServerAppwriteClient(); const two = new ServerAppwriteClient();
  one.headers = { 'X-Appwrite-JWT': 'session-one' }; two.headers = { 'X-Appwrite-JWT': 'session-two' };
  const request = one.prepareRequest('GET', new URL('https://appwrite.example/v1/account'));
  // One shared, short keep-alive Appwrite pool instead of the SDK's per-call dispatcher.
  expect(request.options.dispatcher).toBeInstanceOf(Agent);
  expect(request.options.dispatcher).toBe(two.prepareRequest('GET', new URL('https://appwrite.example/v1/account')).options.dispatcher);
  expect(request.options).not.toHaveProperty('agent');
  expect(request.options.headers).toEqual({ 'X-Appwrite-JWT': 'session-one' });
  expect(two.prepareRequest('GET', new URL('https://appwrite.example/v1/account')).options.headers)
    .toEqual({ 'X-Appwrite-JWT': 'session-two' });
  expect(one.prepareRequest('GET', new URL('https://appwrite.example/v1/account'))).not.toBe(request);
});

it('preserves explicit self-signed transport configuration', () => {
  const client = new ServerAppwriteClient(); client.config.selfSigned = true;
  expect(client.prepareRequest('GET', new URL('https://appwrite.example/v1/account')).options.dispatcher).toEqual({ sdk: true });
});

it('replaces an SDK default header instead of sending a second, differently cased copy', () => {
  const client = new ServerAppwriteClient();
  client.headers = { 'X-Appwrite-Response-Format': '1.6.0', 'x-sdk-name': 'Node.js' };
  client.addHeader('X-Appwrite-Response-Format', '1.9.0').addHeader('X-Appwrite-Impersonate-User-Id', 'target');
  expect(client.prepareRequest('GET', new URL('https://appwrite.example/v1/account')).options.headers).toEqual({
    'X-Appwrite-Response-Format': '1.9.0', 'x-sdk-name': 'Node.js', 'X-Appwrite-Impersonate-User-Id': 'target' });
});

const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
describe('call', () => {
  beforeEach(() => mockSuperCall.mockReset());
  it('retries a read on a fresh URL after a dropped connection', async () => {
    mockSuperCall.mockImplementationOnce(async (_m: string, url: URL) => { url.searchParams.append('queries[0]', 'x'); throw dropped(); })
      .mockResolvedValueOnce({ ok: true });
    const url = new URL('https://appwrite.example/v1/databases/db/collections/c/documents');
    await expect(new ServerAppwriteClient().call('get', url, {}, {})).resolves.toEqual({ ok: true });
    expect(mockSuperCall).toHaveBeenCalledTimes(2);
    expect(String(mockSuperCall.mock.calls[1][1])).toBe('https://appwrite.example/v1/databases/db/collections/c/documents');
  });
  it('never retries a write or an Appwrite error response', async () => {
    mockSuperCall.mockRejectedValue(dropped());
    await expect(new ServerAppwriteClient().call('post', new URL('https://appwrite.example/v1/x'), {}, {})).rejects.toThrow('fetch failed');
    expect(mockSuperCall).toHaveBeenCalledTimes(1);
    mockSuperCall.mockReset().mockRejectedValue(Object.assign(new Error('Not found'), { code: 404 }));
    await expect(new ServerAppwriteClient().call('get', new URL('https://appwrite.example/v1/x'), {}, {})).rejects.toThrow('Not found');
    expect(mockSuperCall).toHaveBeenCalledTimes(1);
  });
});

describe('stalled reads', () => {
  beforeEach(() => mockSuperCall.mockReset());
  const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  it('gives reads two time-limited attempts, then a last one with no limit', async () => {
    const signals: unknown[] = [];
    mockSuperCall.mockImplementation(function (this: ServerAppwriteClient, method: string, url: URL) {
      signals.push(this.prepareRequest(method, url).options.signal);
      return signals.length < 3 ? Promise.reject(timeout()) : Promise.resolve({ ok: true });
    });
    await expect(new ServerAppwriteClient().call('get', new URL('https://appwrite.example/v1/account'), {}, {})).resolves.toEqual({ ok: true });
    expect(signals).toHaveLength(3);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
    expect(signals[2]).toBeUndefined();
  });
  it('stops after the second attempt succeeds, and gives up after the unlimited one fails', async () => {
    let calls = 0;
    mockSuperCall.mockImplementation(() => (++calls === 1 ? Promise.reject(timeout()) : Promise.resolve({ ok: calls })));
    await expect(new ServerAppwriteClient().call('get', new URL('https://appwrite.example/v1/account'), {}, {})).resolves.toEqual({ ok: 2 });
    mockSuperCall.mockReset().mockRejectedValue(dropped());
    await expect(new ServerAppwriteClient().call('get', new URL('https://appwrite.example/v1/account'), {}, {})).rejects.toThrow('fetch failed');
    expect(mockSuperCall).toHaveBeenCalledTimes(3);
  });
  it('gives writes no time limit and never retries them', async () => {
    const signals: unknown[] = [];
    mockSuperCall.mockImplementation(function (this: ServerAppwriteClient, method: string, url: URL) {
      signals.push(this.prepareRequest(method, url).options.signal);
      return Promise.reject(timeout());
    });
    await expect(new ServerAppwriteClient().call('patch', new URL('https://appwrite.example/v1/x'), {}, {})).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(signals).toEqual([undefined]);
  });
});
