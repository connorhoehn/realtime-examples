// cell-router/src/resolve-request.ts
//
// GATEWAY-SIDE ORCHESTRATOR — request -> shard key -> owning cell.
//
// This is the host-specific composition seam (cell-architecture design,
// "WHERE-IT-GOES SYNTHESIS"). The generic placement kernel (`CellResolver`)
// is now PURE: it exposes `resolveKey(shardKey)` and `resolveKnownCell(cellId)`
// and knows nothing about WS requests, JWTs, query params, or HTTP. All of
// that gateway-flavored extraction lives HERE, in the consumer, so the kernel
// stays lift-ready for a future `distributed-core/cell` promotion (it would
// move with zero request/JWT/HTTP knowledge attached).
//
// The resolver is typed structurally (not as the concrete `CellResolver`
// class) so this orchestrator composes against the kernel's PURE surface only
// — the same shape any lifted kernel would expose.

import { extractShardKey, readCellPin, ExtractableRequest } from './shard-key';
import { CellDescriptor, CellResolution } from './types';

/**
 * The pure placement surface this orchestrator composes against. `CellResolver`
 * satisfies it; so would a future lifted `distributed-core/cell` resolver. We
 * depend on the methods, not the class.
 */
export interface PureCellResolver {
    /** Place a freshly-extracted shard key onto an ACTIVE cell (ring lookup). */
    resolveKey(shardKey: string): CellDescriptor;
    /** Look up a KNOWN cell by id regardless of drain status, or undefined. */
    resolveKnownCell(cellId: string): CellDescriptor | undefined;
}

/**
 * Full resolution from a request: extract the shard key (org/user/default) and
 * any client-supplied cell pin, then map to the owning cell via the pure
 * resolver.
 *
 * Honors the new-vs-existing distinction: if the request carries a known,
 * still-existing cell pin (`?cell=<id>` or the `x-cell-id` header — set by a
 * client that has connected before), we resolve to THAT cell even if it is now
 * saturated/draining (sticky existing org). Otherwise we place via the ring
 * (active cells only — saturated cells skipped for new orgs).
 *
 * Previously this lived as `CellResolver.resolveRequest`; it was lifted out so
 * the resolver carries no gateway/WS/JWT knowledge.
 */
export function resolveRequest(
    resolver: PureCellResolver,
    req: ExtractableRequest,
): CellResolution {
    const { key, source } = extractShardKey(req);
    const pinned = readCellPin(req);
    if (pinned) {
        const known = resolver.resolveKnownCell(pinned);
        if (known) {
            return { shardKey: key, shardKeySource: source, cell: known, pinned: true };
        }
        // Pinned cell vanished (e.g. drained + removed) — fall through to a
        // fresh ring placement.
    }
    const cell = resolver.resolveKey(key);
    return { shardKey: key, shardKeySource: source, cell, pinned: false };
}
