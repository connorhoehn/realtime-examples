// utils/org-claim.ts
//
// MIRROR of cell-router/src/shard-key.ts's ORG_CLAIM_KEYS + org extraction.
// These two are SEPARATE npm packages (cell-router/ has its own package.json +
// tsconfig with no path alias to this src/), so they cannot share a literal
// import without a workspace/publish change. Keep this list BYTE-IDENTICAL to
// the router's — enforced by test/org-claim-parity.test.js. If the router and
// the gateway disagree on which claim names an org, a token routes to cell-X
// but authorizes as org-less → a cross-tenant split-brain. The list is the
// load-bearing contract.

/** Org/tenant claim names, in precedence order. MUST match cell-router/src/shard-key.ts. */
export const ORG_CLAIM_KEYS = ['custom:orgId', 'orgId', 'org_id', 'org', 'custom:org_id'] as const;

/**
 * Read the org/tenant id from decoded JWT claims. Returns `undefined` when no
 * org claim is present (an org-less token). Callers in authz MUST treat absence
 * as `null`/fail-open — NEVER substitute the router's `default-org` placement
 * fallback, which would make every org-less token a member of one shared tenant.
 */
export function readOrgClaim(decoded: Record<string, unknown> | null | undefined): string | undefined {
    if (!decoded) return undefined;
    for (const k of ORG_CLAIM_KEYS) {
        const v = decoded[k];
        if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return undefined;
}
