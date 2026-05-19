// src/observability/postmortem.ts
//
// Postmortem endpoint helper. Surfaces distributed-core's
// `Cluster.snapshot()` (v0.4.0+ — structured object with membership,
// ownership, locks, inflightRebalances, walPosition, metrics) over a tiny
// HTTP handler so /internal/postmortem becomes a one-shot incident-response
// view of cluster state.
//
// Wiring:
//   - The handler is registered alongside /internal/metrics in src/server.js
//     and shares the same auth gate (today: open — internal/admin scope is
//     enforced at the network layer).
//   - The cluster instance is resolved from the RoomOwnershipService
//     singleton (the same lazy-bootstrap path that gives us PeerMessaging
//     and the secondary presence registry). When ownership routing is off
//     (NullRoomOwnershipService), the singleton has no cluster — we report
//     `wired: false` rather than 500ing.
//
// Response shape:
//   - 200 + cluster.snapshot() body  → cluster wired and snapshot taken.
//   - 200 + { error, wired: false }  → cluster not wired (flag off, etc).
//   - 500 + { error, wired: true }   → snapshot() threw.
//
// All bodies are JSON; no new deps — JSON.stringify of the snapshot is
// sufficient (the snapshot type is JSON-friendly by design, see
// distributed-core/src/cluster/Cluster.ts:728 docstring).

import * as http from 'http';
import { writeJson as srWriteJson } from '@connorhoehn/service-runtime';

// Tests (test/postmortem.test.js, test/server/internal-postmortem.test.js)
// pin Content-Type to `application/json` exactly — no charset suffix. The
// library default is `application/json; charset=utf-8`, so we pass an explicit
// header override to preserve the legacy wire format.
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export interface PostmortemOpts {
    logger?: { warn?: (...args: any[]) => void; error?: (...args: any[]) => void } | null;
    getRoomOwnershipService?: (opts: any) => Promise<any>;
    resolveCluster?: (opts: PostmortemOpts) => Promise<any | null>;
}

/**
 * Resolve the Cluster instance the gateway is running on, if any.
 *
 * Routes through the RoomOwnershipService singleton (which lazy-bootstraps
 * the cluster on first call). When ownership routing is disabled, the
 * singleton is a NullRoomOwnershipService whose `cluster` property is
 * undefined — we treat that as "not wired" and return null.
 *
 * @param opts
 * @param opts.logger
 * @param opts.getRoomOwnershipService — DI seam for tests.
 *   Defaults to the singleton getter from src/services/room-ownership-service.
 * @returns the Cluster instance or null.
 */
async function resolveCluster(opts: PostmortemOpts = {}): Promise<any | null> {
    const getter = opts.getRoomOwnershipService
        // eslint-disable-next-line global-require
        || (require('../services/room-ownership-service') as any).getRoomOwnershipService;
    let svc: any = null;
    try {
        svc = await getter({ logger: opts.logger });
    } catch (_err) {
        // bootstrap failure is already logged inside getRoomOwnershipService;
        // surface it as "not wired" to the caller.
        return null;
    }
    if (!svc) return null;
    // RoomOwnershipService stashes the Cluster facade on `cluster` (Phase 3+).
    // NullRoomOwnershipService does NOT have one. The presence/absence of
    // `cluster.snapshot` is the precise signal for "wired".
    const cluster = svc.cluster || null;
    if (!cluster || typeof cluster.snapshot !== 'function') return null;
    return cluster;
}

/**
 * HTTP handler for `GET /internal/postmortem`.
 *
 * Always responds with `Content-Type: application/json`. Status code:
 *   - 200 — snapshot taken or cluster intentionally not wired.
 *   - 500 — `cluster.snapshot()` threw (genuinely unexpected).
 *
 * The handler does NOT enforce authentication — the auth gate matches
 * /internal/metrics (open today; if /internal/metrics ever grows a header
 * or IP allowlist, /internal/postmortem must be moved behind the same
 * gate by the caller in src/server.js).
 *
 * @param req
 * @param res
 * @param opts
 * @param opts.logger
 * @param opts.getRoomOwnershipService — DI for tests
 * @param opts.resolveCluster — DI for tests (skips the singleton)
 */
async function handlePostmortem(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    opts: PostmortemOpts = {},
): Promise<void> {
    const logger = opts.logger || null;
    const writeJson = (status: number, body: any): void => {
        srWriteJson(res, status, body, { headers: JSON_HEADERS });
    };

    let cluster: any = null;
    try {
        cluster = opts.resolveCluster
            ? await opts.resolveCluster(opts)
            : await resolveCluster(opts);
    } catch (err: any) {
        if (logger && logger.warn) {
            logger.warn('[postmortem] failed to resolve cluster', {
                error: err && err.message,
            });
        }
        cluster = null;
    }

    if (!cluster) {
        writeJson(200, { error: 'cluster not wired', wired: false });
        return;
    }

    let snapshot: any;
    try {
        snapshot = cluster.snapshot();
    } catch (err: any) {
        const message = (err && err.message) || String(err);
        if (logger && logger.error) {
            logger.error('[postmortem] cluster.snapshot() threw', { error: message });
        }
        writeJson(500, { error: message, wired: true });
        return;
    }

    writeJson(200, snapshot);
}

export {
    handlePostmortem,
    // Exported for unit tests / introspection — not part of the public surface.
    resolveCluster as _resolveCluster,
};

// Also export _internal for backward compatibility with existing test imports
export const _internal = {
    resolveCluster,
};
