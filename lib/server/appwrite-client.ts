import { Client } from 'node-appwrite';
// node-appwrite 33 sends requests with its own undici 6 fetch, and this Agent is
// passed to it as the dispatcher. Keep undici on major 7: it accepts undici 6's
// request handlers (checked against the live project), while undici 8 rejects
// older handlers ("invalid onRequestStart method"), which would fail every call.
import { Agent } from 'undici';
import { installAppwriteDiagnostics } from '@/lib/server/appwrite-diagnostics';

// Logs where slow Appwrite requests spend their time (see appwrite-diagnostics).
installAppwriteDiagnostics();

/** One connection pool for all Appwrite calls in this server instance, with
 * undici's normal keep-alive so requests reuse open connections and skip a TLS
 * handshake. (Closing idle connections after 1 s did not reduce the Dec 10
 * stalls; Appwrite support traced those to the network path to their CDN.) */
const appwriteAgent = new Agent({ connect: { timeout: 5_000 } });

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
  /** Reads (GET) are retried when an attempt stalls past its limit in
   * READ_ATTEMPT_LIMITS_MS or the connection drops (ECONNRESET and similar), as
   * Appwrite support advised: a healthy read from sin1 finishes well under a
   * second, so ~2 s per attempt turns most network stalls into a ~2 s delay. The
   * last attempt has no time limit, so a genuinely slow read (a large report page)
   * still completes. Writes are never retried: a stalled write may already have
   * been applied. Calls slower than SLOW_CALL_MS are logged with method and path. */
  override async call(...args: Parameters<Client['call']>) {
    const [method, url, ...rest] = args;
    const isRead = String(method).toUpperCase() === 'GET';
    // prepareRequest appends GET params to the URL object it is given, so each
    // attempt must start from an untouched copy.
    const original = String(url);
    const started = Date.now();
    const limits = isRead ? READ_ATTEMPT_LIMITS_MS : [null];
    try {
      for (let attempt = 0; ; attempt++) {
        const limit = limits[attempt] ?? null;
        try {
          const result = await this.attempt(limit ? AbortSignal.timeout(limit) : null, () => super.call(method, new URL(original), ...rest));
          // The SDK adds a hidden toString before applying model defaults and
          // parses nested JSON as null-prototype objects. React rejects both.
          // Clone JSON only, preserving int64 values and leaving downloads alone.
          return result && typeof result === 'object' && !(result instanceof ArrayBuffer)
            ? structuredClone(result)
            : result;
        } catch (error) {
          const stalled = isStall(error);
          if (!isRead || attempt >= limits.length - 1 || !(stalled || isDroppedConnection(error))) throw error;
          console.warn('[appwrite] Retrying a read', { reason: stalled ? 'stalled' : 'dropped connection', attempt: attempt + 1,
            path: safePath(url), afterMs: Date.now() - started });
        }
      }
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
/** Per-attempt limits for reads: two 2 s attempts, then one with no limit. */
const READ_ATTEMPT_LIMITS_MS: ReadonlyArray<number | null> = [2_000, 2_000, null];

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
