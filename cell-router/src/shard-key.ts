// cell-router/src/shard-key.ts
//
// Shard-key extraction. The router routes by `orgId` (preferred) and falls
// back to `userId`, then to a default key — mirroring how the gateway's
// auth-middleware (src/middleware/auth-middleware.ts) reads identity from a
// request, so the router places a connection on the SAME cell the gateway
// will later attribute it to.
//
// How the gateway derives identity (studied from auth-middleware.ts):
//   - JWT is carried in the `Sec-WebSocket-Protocol` header as
//     `bearer-token-v1, <jwt>` (marker first, token second), or in the
//     deprecated `?token=` query param.
//   - userId = JWT `sub` claim.
//   - In SKIP_AUTH (dev) mode the gateway ALSO honours `?userId=` and only
//     decodes (does not verify) the token. The router intentionally does NOT
//     verify signatures either — it is an L7 *placement* decision in front of
//     the gateway, which performs the authoritative verification. The router
//     only needs the routing key; a forged token can at worst land a client
//     on a cell, where the gateway then rejects it on real verification.
//
// orgId source: the gateway does not yet surface an org claim in its
// UserContext, but the design (§3/§4) makes orgId the shard key. We read it
// from the conventional Cognito-style claims (`custom:orgId`, `orgId`,
// `org_id`, `org`). When absent we fall back to userId so an anonymous /
// org-less connection is still deterministically pinned to one cell. The
// gateway's own default-tenant convention is `DEFAULT_ORG_ID = 'default-org'`
// (src/realtime-fanout/room/RoomService.ts), which we mirror as the final
// fallback key.

import * as jwt from 'jsonwebtoken';

export const DEFAULT_ORG_ID = 'default-org';

/** Claim names, in precedence order, that may carry the org/tenant id. */
const ORG_CLAIM_KEYS = ['custom:orgId', 'orgId', 'org_id', 'org', 'custom:org_id'] as const;

export interface ShardKeyResult {
    key: string;
    source: 'org' | 'user' | 'default';
}

/** Minimal request shape the extractor needs (matches http.IncomingMessage). */
export interface ExtractableRequest {
    url?: string;
    headers: Record<string, string | string[] | undefined>;
}

/**
 * Pull the raw JWT out of a request the same way the gateway does:
 * prefer the `Sec-WebSocket-Protocol: bearer-token-v1, <jwt>` subprotocol,
 * fall back to the deprecated `?token=` query param.
 */
export function extractRawToken(req: ExtractableRequest): string | undefined {
    const protocolHeader = req.headers['sec-websocket-protocol'];
    if (protocolHeader) {
        const protocols = (Array.isArray(protocolHeader) ? protocolHeader.join(',') : protocolHeader)
            .split(',')
            .map((p) => p.trim());
        const markerIdx = protocols.indexOf('bearer-token-v1');
        if (markerIdx !== -1 && protocols.length > markerIdx + 1) {
            const tok = protocols[markerIdx + 1];
            if (tok) return tok;
        }
    }

    if (req.url) {
        try {
            const url = new URL(req.url, 'http://localhost');
            const queryToken = url.searchParams.get('token');
            if (queryToken) return queryToken;
        } catch {
            /* malformed url — fall through */
        }
    }
    return undefined;
}

/**
 * Read a CELL PIN from a request — a client telling the router "I already live
 * on this cell" (sticky-by-cell, design §3). Set after a client's first
 * resolution so subsequent reconnects re-home to the SAME cell even if that
 * cell has since gone saturated/draining (existing-org semantics — its data
 * lives there). Sources, in precedence order:
 *   1. `x-cell-id` header
 *   2. `?cell=` query param
 * Returns the trimmed cell id, or undefined if no pin is present.
 */
export function readCellPin(req: ExtractableRequest): string | undefined {
    const header = req.headers['x-cell-id'];
    if (header) {
        const v = Array.isArray(header) ? header[0] : header;
        if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    if (req.url) {
        try {
            const url = new URL(req.url, 'http://localhost');
            const q = url.searchParams.get('cell');
            if (q && q.trim() !== '') return q.trim();
        } catch {
            /* malformed url — ignore */
        }
    }
    return undefined;
}

function readOrgClaim(decoded: Record<string, unknown>): string | undefined {
    for (const k of ORG_CLAIM_KEYS) {
        const v = decoded[k];
        if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return undefined;
}

/**
 * Extract the shard key from a request.
 *
 * Resolution order (mirrors gateway identity derivation, prefers org):
 *   1. org claim from the (decoded, unverified) JWT  -> source 'org'
 *   2. `?org=` query param (explicit override; also covers SKIP_AUTH dev)  -> 'org'
 *   3. `sub` claim from the JWT (= gateway userId)  -> 'user'
 *   4. `?userId=` query param (SKIP_AUTH dev path)  -> 'user'
 *   5. DEFAULT_ORG_ID  -> 'default'  (anonymous / no identity at all)
 */
export function extractShardKey(req: ExtractableRequest): ShardKeyResult {
    let url: URL | undefined;
    if (req.url) {
        try {
            url = new URL(req.url, 'http://localhost');
        } catch {
            /* ignore */
        }
    }

    const token = extractRawToken(req);
    let decoded: Record<string, unknown> | null = null;
    if (token) {
        try {
            decoded = jwt.decode(token) as Record<string, unknown> | null;
        } catch {
            decoded = null;
        }
    }

    // 1. org claim
    if (decoded) {
        const org = readOrgClaim(decoded);
        if (org) return { key: org, source: 'org' };
    }

    // 2. explicit ?org= override
    const orgParam = url?.searchParams.get('org');
    if (orgParam && orgParam.trim() !== '') {
        return { key: orgParam.trim(), source: 'org' };
    }

    // 3. userId from token sub
    if (decoded && typeof decoded.sub === 'string' && decoded.sub.trim() !== '') {
        return { key: decoded.sub.trim(), source: 'user' };
    }

    // 4. ?userId= (SKIP_AUTH dev path)
    const userParam = url?.searchParams.get('userId');
    if (userParam && userParam.trim() !== '') {
        return { key: userParam.trim(), source: 'user' };
    }

    // 5. anonymous default
    return { key: DEFAULT_ORG_ID, source: 'default' };
}
