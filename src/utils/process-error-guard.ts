// src/utils/process-error-guard.ts
//
// Process-level guard for errors nobody awaited (NFR #76).
//
// A DynamoDB (or Redis, or platform) outage surfaces as a rejected promise
// from some fire-and-forget write. Before this guard, ANY unhandled
// rejection triggered graceful shutdown, so a 1 s DynamoDB-local restart
// dropped every WebSocket on the gateway. A failed network request is not
// process corruption: the request that failed is already lost, and every
// other socket and service is fine. So:
//
//   - recoverable (a network / AWS-service failure of one request): log it
//     with its stack and keep serving;
//   - anything else (a programming error, an invariant violation, an
//     exception from our own code): keep the old behaviour and shut down.
//
// Logging is rate-limited per error signature so an outage that fails
// hundreds of writes logs a handful of stacks plus a suppressed count.

/** Socket / DNS error codes that mean "a remote dependency is unreachable". */
const RECOVERABLE_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ECONNABORTED',
    'ETIMEDOUT',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENETDOWN',
    'EAI_AGAIN',
    'ENOTFOUND',
    'ERR_SOCKET_CONNECTION_TIMEOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_SOCKET',
]);

/** AWS SDK / transport error names that describe one failed request. */
const RECOVERABLE_NAMES = new Set([
    'TimeoutError',
    'RequestTimeout',
    'RequestTimeoutException',
    'ServiceUnavailable',
    'ServiceUnavailableException',
    'InternalServerError',
    'ThrottlingException',
    'ProvisionedThroughputExceededException',
    'RequestLimitExceeded',
    'TransactionConflictException',
    // node-redis: the connection dropped under an in-flight command; the
    // client reconnects on its own (restarted the gateway at 10:13:07 on
    // 2026-09-23 before this was listed).
    'SocketClosedUnexpectedlyError',
    'ConnectionTimeoutError',
]);

const RECOVERABLE_MESSAGE = /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|Connection is closed|connect ETIMEDOUT)\b/;

type ErrLike = {
    code?: unknown;
    name?: unknown;
    message?: unknown;
    cause?: unknown;
    errors?: unknown;
    $metadata?: unknown;
};

/**
 * Names that are a failed request but NOT the dependency being unreachable:
 * the service answered and said no. Recoverable for the process guard, but an
 * HTTP route should not tell its caller "the store is down, retry" for them.
 */
const CONFLICT_NAMES = new Set(['TransactionConflictException']);

function matchesFailure(err: unknown, depth: number, acceptServiceAnswer: boolean): boolean {
    if (!err || typeof err !== 'object' || depth > 5) return false;
    const e = err as ErrLike;
    if (typeof e.code === 'string' && RECOVERABLE_CODES.has(e.code)) return true;
    const named = (n: unknown): boolean =>
        typeof n === 'string' && RECOVERABLE_NAMES.has(n) && (acceptServiceAnswer || !CONFLICT_NAMES.has(n));
    if (named(e.name)) return true;
    // Some libraries subclass Error without setting `name` (node-redis's
    // SocketClosedUnexpectedlyError reads as name 'Error'); the class says it.
    if (named((err as { constructor?: { name?: unknown } }).constructor?.name)) return true;
    // Any AWS SDK service exception carries $metadata: the service answered
    // (or the transport failed) for that one request.
    if (acceptServiceAnswer && e.$metadata && typeof e.$metadata === 'object') return true;
    if (typeof e.message === 'string' && RECOVERABLE_MESSAGE.test(e.message)) return true;
    if (Array.isArray(e.errors) && e.errors.some((x) => matchesFailure(x, depth + 1, acceptServiceAnswer))) return true;
    if (e.cause) return matchesFailure(e.cause, depth + 1, acceptServiceAnswer);
    return false;
}

/**
 * True when `err` (or anything in its cause / AggregateError chain) is a
 * failed request to a remote dependency rather than a bug in this process.
 */
export function isRecoverableError(err: unknown): boolean {
    return matchesFailure(err, 0, true);
}

/**
 * Narrower than isRecoverableError: true only when the dependency could not
 * serve the request at all — refused / reset / timed-out connection, DNS
 * failure, or an explicit unavailable / throttled answer. A service exception
 * that merely carries `$metadata` (ValidationException,
 * ResourceNotFoundException, ...) is NOT here: that is usually our request
 * being wrong, and retrying it will not help. HTTP routes use this to choose
 * 503 + Retry-After over 500 (see src/utils/http-dependency-failure.ts).
 */
export function isDependencyUnavailableError(err: unknown): boolean {
    return matchesFailure(err, 0, false);
}

interface GuardLogger {
    warn(obj: Record<string, unknown>, msg: string): void;
    error(obj: Record<string, unknown>, msg: string): void;
}

export interface ProcessErrorGuardOptions {
    logger: GuardLogger;
    /** Called for a non-recoverable error; the caller starts shutdown. */
    onFatal: (kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => void;
    /** Stacks logged per signature per window before suppressing (default 3). */
    logsPerWindow?: number;
    windowMs?: number;
    now?: () => number;
}

export interface ProcessErrorGuard {
    handle(kind: 'uncaughtException' | 'unhandledRejection', err: unknown): 'recovered' | 'fatal';
    /** Recoverable errors seen since start, for tests and diagnostics. */
    recoveredCount(): number;
}

function signature(err: unknown): string {
    const e = (err && typeof err === 'object' ? err : {}) as ErrLike;
    const code = typeof e.code === 'string' ? e.code : '';
    const name = typeof e.name === 'string' ? e.name : '';
    return `${name}:${code}`;
}

export function createProcessErrorGuard(opts: ProcessErrorGuardOptions): ProcessErrorGuard {
    const logsPerWindow = opts.logsPerWindow ?? 3;
    const windowMs = opts.windowMs ?? 60_000;
    const now = opts.now ?? Date.now;
    const windows = new Map<string, { start: number; logged: number; suppressed: number }>();
    let recovered = 0;

    return {
        handle(kind, err) {
            if (!isRecoverableError(err)) {
                opts.onFatal(kind, err);
                return 'fatal';
            }
            recovered += 1;
            const sig = signature(err);
            const t = now();
            let w = windows.get(sig);
            if (!w || t - w.start >= windowMs) {
                if (w && w.suppressed > 0) {
                    opts.logger.warn(
                        { kind, signature: sig, suppressed: w.suppressed },
                        '[process-guard] recoverable errors suppressed in the last window',
                    );
                }
                w = { start: t, logged: 0, suppressed: 0 };
                windows.set(sig, w);
            }
            if (w.logged < logsPerWindow) {
                w.logged += 1;
                const e = err as { ddbCommand?: unknown; ddbTable?: unknown; ddbCallSite?: unknown };
                opts.logger.warn(
                    {
                        kind, signature: sig, err, recoveredTotal: recovered,
                        ...(e.ddbCommand ? { ddbCommand: e.ddbCommand, ddbTable: e.ddbTable, ddbCallSite: e.ddbCallSite } : {}),
                    },
                    `[process-guard] recoverable ${kind} (a remote dependency failed one request) — kept serving`,
                );
            } else {
                w.suppressed += 1;
            }
            return 'recovered';
        },
        recoveredCount: () => recovered,
    };
}
