import { Client } from 'node-appwrite';
// node-appwrite 33 sends requests with its own undici 6 fetch, and this Agent is
// passed to it as the dispatcher. Keep undici on major 7: it accepts undici 6's
// request handlers (checked against the live project), while undici 8 rejects
// older handlers ("invalid onRequestStart method"), which would fail every call.
import { Agent } from 'undici';
import { installAppwriteDiagnostics } from '@/lib/server/appwrite-diagnostics';

// Logs where slow Appwrite requests spend their time (see appwrite-diagnostics).
installAppwriteDiagnostics();

/** One connection pool for all Appwrite calls in this server instance.
 * Production logs showed reused (kept-alive) connections hanging 5-23 s while a
 * new connection answered in ~0.3 s, so idle connections are closed after 1 s
 * instead of being parked for reuse. A reconnect in the same region costs ~15 ms.
 * Bursts (a page's parallel reads) still share open connections. */
const appwriteAgent = new Agent({ keepAliveTimeout: 1_000, keepAliveMaxTimeout: 1_000, connect: { timeout: 5_000 } });

/** Every Appwrite request uses the shared pool above (the SDK only sets its own
 * dispatcher for self-signed endpoints). Headers/credentials stay on each
 * Client/request; no response or auth is cached. */
export class ServerAppwriteClient extends Client {
  /** The SDK stores added headers in lowercase beside its mixed-case defaults, so
   * both were sent and Appwrite kept the default 1.6.0 response format (which has
   * no `impersonator` field). Replace any default spelled differently. */
  override addHeader(header: string, value: string) {
    for (const key of Object.keys(this.headers)) if (key.toLowerCase() === header.toLowerCase()) delete this.headers[key];
    this.headers[header] = value;
    return this;
  }
  override prepareRequest(...args: Parameters<Client['prepareRequest']>) {
    const prepared = super.prepareRequest(...args);
    if (!this.config.selfSigned && typeof globalThis.fetch === 'function') {
      const options = prepared.options as RequestInit & { dispatcher?: unknown; agent?: unknown };
      options.dispatcher = appwriteAgent;
      delete options.agent;
    }
    // Explicit self-signed configurations retain the SDK's TLS transport.
    if (this.attemptSignal) (prepared.options as RequestInit).signal = this.attemptSignal;
    return prepared;
  }
  /** Set only while super.call runs its synchronous prepareRequest (see call). */
  private attemptSignal: AbortSignal | null = null;
  /** Reads (GET) get one retry when the connection was dropped (ECONNRESET and
   * similar) or the first attempt stalls past READ_STALL_MS. Production showed
   * reads either finishing within ~2 s or hanging 5-23 s, which points to stalled
   * connections; a second attempt starts on another connection and has no time
   * limit, so a genuinely slow read still completes. Writes are never retried.
   * Calls slower than SLOW_CALL_MS are logged with method and path only. */
  override async call(...args: Parameters<Client['call']>) {
    const [method, url, ...rest] = args;
    const isRead = String(method).toUpperCase() === 'GET';
    // prepareRequest appends GET params to the URL object it is given, so a retry
    // must start from an untouched copy.
    const original = String(url);
    const started = Date.now();
    try {
      return await this.attempt(isRead ? AbortSignal.timeout(READ_STALL_MS) : null, () => super.call(method, new URL(original), ...rest));
    } catch (error) {
      const stalled = isStall(error);
      if (!isRead || !(stalled || isDroppedConnection(error))) throw error;
      console.warn('[appwrite] Retrying a read', { reason: stalled ? 'stalled' : 'dropped connection', path: safePath(url), afterMs: Date.now() - started });
      return await super.call(method, new URL(original), ...rest);
    } finally {
      const ms = Date.now() - started;
      if (ms >= SLOW_CALL_MS) console.warn('[appwrite] Slow call', { method: String(method).toUpperCase(), path: safePath(url), ms });
    }
  }
  /** super.call runs prepareRequest synchronously before its first await, so the
   * signal is attached to exactly this request even when calls overlap. */
  private attempt<T>(signal: AbortSignal | null, run: () => Promise<T>) {
    this.attemptSignal = signal;
    try { return run(); } finally { this.attemptSignal = null; }
  }
}

const SLOW_CALL_MS = 3_000;
/** Normal reads finished within ~2 s in production; stalls ran 5-23 s. */
const READ_STALL_MS = 5_000;

/** The first-attempt timeout fired (not a caller abort or an Appwrite error). */
function isStall(error: unknown) {
  const name = (error as { name?: unknown })?.name;
  return name === 'TimeoutError' || ((error as { cause?: { name?: unknown } })?.cause?.name === 'TimeoutError');
}
const DROPPED_CONNECTION_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CLOSED']);

/** True for transport failures (no HTTP response), never for an Appwrite error response. */
export function isDroppedConnection(error: unknown) {
  if (!(error instanceof TypeError)) return false;
  let cause: unknown = (error as { cause?: unknown }).cause;
  for (let depth = 0; cause && depth < 3; depth++) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && DROPPED_CONNECTION_CODES.has(code)) return true;
    cause = (cause as { cause?: unknown }).cause;
  }
  return error.message === 'fetch failed';
}

/** Path without the query string, so logs never carry query values. */
function safePath(url: unknown) {
  try { return new URL(String(url)).pathname; } catch { return ''; }
}
