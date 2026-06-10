// src/core/upgrade-admission.ts
//
// B3 (admission hardening) — fast, observable refusal of HTTP→WS upgrade
// attempts that trip a capacity limit BEFORE authentication runs.
//
// Three refusal reasons, mirroring the three pre-auth checks in server.ts'
// `upgrade` handler (in evaluation order):
//   total_limit    — MAX_TOTAL_CONNECTIONS reached            → 503
//   ip_limit       — MAX_CONNECTIONS_PER_IP reached           → 429
//   admission_gate — wave20-d2 AdmissionGate (concurrent auth
//                    handshake cap) saturated                 → 503
//
// Prior behavior (pre-B3): each branch wrote a bare status line
// (`HTTP/1.1 503 Service Unavailable\r\n\r\n` / 429 for per-IP) and
// destroyed the socket — visible to curl, but with no Retry-After hint,
// no body, no Connection: close, and NO metrics. This module preserves
// the existing status-code semantics (429 for the per-client cap, 503
// for server-wide saturation — both valid carriers for Retry-After per
// RFC 9110 §10.2.3) and adds:
//   - `Retry-After: <seconds>` (default 5, env WS_REJECT_RETRY_AFTER_SECONDS)
//   - a small JSON body so curl/proxy debugging sees the refusal reason
//   - `Connection: close` so well-behaved clients don't linger
//   - wsg_connection_rejections_total{reason} counter increments
//
// Browsers cannot read upgrade-response headers from the JS WebSocket
// layer; the Retry-After is for reverse proxies, load balancers, and
// non-browser clients (same posture as the X-Auth-Error-Code header on
// the 401 auth-failure path).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const promMetrics = require('../observability/metrics') as any;

export type ConnectionRejectionReason = 'total_limit' | 'ip_limit' | 'admission_gate';

export const DEFAULT_REJECT_RETRY_AFTER_SECONDS = 5;

interface StatusLine {
    code: number;
    text: string;
}

const STATUS_BY_REASON: Record<ConnectionRejectionReason, StatusLine> = {
    total_limit: { code: 503, text: 'Service Unavailable' },
    ip_limit: { code: 429, text: 'Too Many Requests' },
    admission_gate: { code: 503, text: 'Service Unavailable' },
};

/**
 * Resolve the Retry-After hint (seconds) from the environment.
 * WS_REJECT_RETRY_AFTER_SECONDS must be a positive integer; anything
 * else (missing, NaN, zero, negative) falls back to the default of 5s.
 */
export function resolveRejectRetryAfterSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const raw = env.WS_REJECT_RETRY_AFTER_SECONDS;
    if (raw === undefined || raw === null || raw === '') return DEFAULT_REJECT_RETRY_AFTER_SECONDS;
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_REJECT_RETRY_AFTER_SECONDS;
    return parsed;
}

/**
 * Refuse an in-flight HTTP→WS upgrade: write a complete HTTP error
 * response (status + Retry-After + JSON body + Connection: close),
 * destroy the raw socket, and increment the per-reason rejection
 * counter. Never throws — a refusal path must not take down the
 * upgrade handler.
 *
 * @param socket  raw net.Socket from the `upgrade` event
 * @param reason  which admission check tripped
 * @param opts.retryAfterSeconds  pre-resolved Retry-After value
 *        (callers that parsed env once at boot pass it here; defaults
 *        to resolving from process.env on each call)
 */
export function rejectUpgrade(
    socket: any,
    reason: ConnectionRejectionReason,
    opts?: { retryAfterSeconds?: number },
): void {
    const status = STATUS_BY_REASON[reason] ?? STATUS_BY_REASON.admission_gate;
    const retryAfterSeconds = (
        typeof opts?.retryAfterSeconds === 'number'
        && Number.isFinite(opts.retryAfterSeconds)
        && opts.retryAfterSeconds > 0
    )
        ? Math.floor(opts.retryAfterSeconds)
        : resolveRejectRetryAfterSeconds();

    const body = JSON.stringify({
        code: 'CONNECTION_REJECTED',
        reason,
        retryAfterSeconds,
    });
    const response = [
        `HTTP/1.1 ${status.code} ${status.text}`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body)}`,
        `Retry-After: ${retryAfterSeconds}`,
        'Connection: close',
        '',
        body,
    ].join('\r\n');

    try {
        socket.write(response);
    } catch (_e) { /* socket may already be gone — refusal must not throw */ }
    try {
        socket.destroy();
    } catch (_e) { /* idempotent best-effort teardown */ }
    try {
        promMetrics.recordConnectionRejection(reason);
    } catch (_e) { /* metric must never break the upgrade handler */ }
}
