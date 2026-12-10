import diagnostics from 'node:diagnostics_channel';

/**
 * Where slow Appwrite requests spend their time. undici (both Node's built-in
 * fetch and the copy node-appwrite uses) publishes request and connection events
 * on these global channels. For any Appwrite request slower than SLOW_MS this logs
 * one line, with path only (no query values, headers or bodies):
 *
 * - queuedMs:  created until its headers went out (waiting for a socket or a new connection)
 * - connectMs: DNS + TCP + TLS for a new connection, or `reused` for a kept-alive one
 * - waitMs:    headers sent until response headers arrived (network + Fastly + Appwrite)
 * - fastly:    the Fastly location that served it, and X-Timer's VE (ms Fastly waited for Appwrite)
 *
 * A request that fails (e.g. our 5 s stall limit) logs the same fields, with `sent`
 * saying whether it ever left this server.
 */
const SLOW_MS = 2_000;

type Timing = { createdAt: number; sentAt?: number; socket?: object; path: string; method: string };
type Request = { origin?: unknown; path?: string; method?: string };

const requests = new WeakMap<object, Timing>();
const connectStarts = new WeakMap<object, number>();
const socketConnectMs = new WeakMap<object, number>();
const socketUses = new WeakMap<object, number>();

function appwriteHost() {
  try { return new URL(process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT || '').host; } catch { return ''; }
}

function isAppwrite(request: Request, host: string) {
  if (!host) return false;
  try { return new URL(String(request.origin)).host === host; } catch { return false; }
}

function header(headers: unknown, name: string) {
  if (!Array.isArray(headers)) return undefined;
  for (let i = 0; i + 1 < headers.length; i += 2) {
    if (String(headers[i]).toLowerCase() === name) return String(headers[i + 1]);
  }
  return undefined;
}

/** X-Timer is `S<start>,VS0,VE<ms>`; VE is how long Fastly took, mostly waiting for Appwrite. */
function fastlyWaitMs(timer: string | undefined) {
  const match = timer?.match(/VE(\d+)/);
  return match ? Number(match[1]) : undefined;
}

function phases(timing: Timing, now: number) {
  const socket = timing.socket;
  const uses = socket ? socketUses.get(socket) ?? 0 : 0;
  return {
    method: timing.method,
    path: timing.path,
    totalMs: now - timing.createdAt,
    queuedMs: timing.sentAt !== undefined ? timing.sentAt - timing.createdAt : undefined,
    connectMs: socket ? (uses > 1 ? 'reused' : socketConnectMs.get(socket)) : undefined,
    waitMs: timing.sentAt !== undefined ? now - timing.sentAt : undefined,
  };
}

let installed = false;

export function installAppwriteDiagnostics() {
  if (installed) return;
  installed = true;
  const host = appwriteHost();

  diagnostics.subscribe('undici:request:create', message => {
    const { request } = message as { request: Request };
    if (!isAppwrite(request, host)) return;
    requests.set(request as object, {
      createdAt: Date.now(),
      path: String(request.path || '').split('?')[0].replace(/\/[0-9a-f]{20}(?=\/|$)/g, '/{id}'),
      method: String(request.method || ''),
    });
  });

  diagnostics.subscribe('undici:client:beforeConnect', message => {
    const { connectParams } = message as { connectParams: { host?: string } };
    if (connectParams?.host === host) connectStarts.set(connectParams, Date.now());
  });

  diagnostics.subscribe('undici:client:connected', message => {
    const { connectParams, socket } = message as { connectParams: object; socket: object };
    const started = connectStarts.get(connectParams);
    if (started !== undefined && socket) socketConnectMs.set(socket, Date.now() - started);
  });

  diagnostics.subscribe('undici:client:connectError', message => {
    const { connectParams, error } = message as { connectParams: { host?: string }; error?: { code?: string } };
    const started = connectStarts.get(connectParams);
    if (started === undefined) return;
    const ms = Date.now() - started;
    if (ms >= SLOW_MS) console.warn('[appwrite-timing] Connection failed', { ms, code: error?.code });
  });

  diagnostics.subscribe('undici:client:sendHeaders', message => {
    const { request, socket } = message as { request: object; socket: object };
    const timing = requests.get(request);
    if (!timing) return;
    timing.sentAt = Date.now();
    timing.socket = socket;
    if (socket) socketUses.set(socket, (socketUses.get(socket) ?? 0) + 1);
  });

  diagnostics.subscribe('undici:request:headers', message => {
    const { request, response } = message as { request: object; response: { statusCode?: number; headers?: unknown } };
    const timing = requests.get(request);
    if (!timing) return;
    const now = Date.now();
    if (now - timing.createdAt < SLOW_MS) return;
    const timer = header(response?.headers, 'x-timer');
    console.warn('[appwrite-timing] Slow response', {
      ...phases(timing, now),
      status: response?.statusCode,
      fastlyPop: header(response?.headers, 'x-served-by'),
      fastlyWaitMs: fastlyWaitMs(timer),
      backend: header(response?.headers, 'x-appwrite-backend'),
    });
  });

  diagnostics.subscribe('undici:request:error', message => {
    const { request, error } = message as { request: object; error?: { name?: string; code?: string } };
    const timing = requests.get(request);
    if (!timing) return;
    const now = Date.now();
    if (now - timing.createdAt < SLOW_MS) return;
    console.warn('[appwrite-timing] Request failed', {
      ...phases(timing, now),
      sent: timing.sentAt !== undefined,
      error: error?.name || error?.code,
    });
  });
}
