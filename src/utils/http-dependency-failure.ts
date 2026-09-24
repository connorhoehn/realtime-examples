// src/utils/http-dependency-failure.ts
//
// One answer for "a browser HTTP route's backing store call threw".
//
// Incident 2026-09-24: DynamoDB Local was down and GET /api/chat/conversations
// and GET /api/chat/pins answered `500 INTERNAL_ERROR "failed to read
// conversations"` on every poll. A 500 tells the client "this request is
// broken", so it has nothing to back off on and keeps polling; it also reads
// as a gateway bug in every dashboard. The request was fine — the store was
// unreachable. So:
//
//   - dependency unreachable (refused / reset / timed-out connection, DNS,
//     explicit unavailable / throttled): 503 DEPENDENCY_UNAVAILABLE with a
//     Retry-After header and `retryable: true`, logged at warn;
//   - anything else: the route's own 500 INTERNAL_ERROR, logged at error.
//
// The classification is process-error-guard's, narrowed to exclude service
// exceptions that merely carry `$metadata` (a ValidationException is our bug).

import type { ServerResponse } from 'http';
import { isDependencyUnavailableError } from './process-error-guard';
import { ErrorCodes } from './error-codes';

/** Seconds a client should wait before retrying after a dependency outage. */
export const DEPENDENCY_RETRY_AFTER_S = 5;

interface FailureLogger {
    error?: (msg: string, meta?: Record<string, unknown>) => void;
    warn?: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface StoreFailureOptions {
    /** Log line prefix, e.g. '[chat-pins] read failed'. */
    logTag: string;
    /** The 500 message when the failure is NOT a dependency outage. */
    internalMessage: string;
    corsHeaders?: Record<string, string>;
    logger?: FailureLogger;
    /** Extra fields for the log line (channel, messageId, ...). */
    logContext?: Record<string, unknown>;
}

/**
 * Answer `res` for a thrown store call: 503 + Retry-After when the dependency
 * is unreachable, else 500. No-op on the response if headers already went out.
 * Returns the status it chose (or would have chosen).
 */
export function respondStoreFailure(res: ServerResponse, err: unknown, opts: StoreFailureOptions): 503 | 500 {
    const message = err && typeof err === 'object' && 'message' in err ? (err as Error).message : String(err);
    const unavailable = isDependencyUnavailableError(err);
    const logMeta = { ...(opts.logContext ?? {}), error: message };
    if (unavailable) {
        (opts.logger?.warn ?? opts.logger?.error)?.call(opts.logger, `${opts.logTag} (dependency unavailable)`, logMeta);
    } else {
        opts.logger?.error?.call(opts.logger, opts.logTag, logMeta);
    }
    const status = unavailable ? 503 : 500;
    if (res.headersSent) return status;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.corsHeaders ?? {}) };
    if (unavailable) {
        headers['Retry-After'] = String(DEPENDENCY_RETRY_AFTER_S);
        headers['Cache-Control'] = 'no-store';
        // A cross-origin fetch can only read Retry-After if it is exposed.
        headers['Access-Control-Expose-Headers'] = 'Retry-After';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify({
        error: unavailable
            ? {
                code: ErrorCodes.DEPENDENCY_UNAVAILABLE,
                message: 'a backing store is temporarily unavailable; retry shortly',
                retryable: true,
                retryAfterSeconds: DEPENDENCY_RETRY_AFTER_S,
            }
            : { code: 'INTERNAL_ERROR', message: opts.internalMessage },
    }));
    return status;
}
