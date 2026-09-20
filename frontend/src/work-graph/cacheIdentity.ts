const unscopedCredentials = new Map<string | null, number>();
let nextNamespace = 0;

/** Cache namespace only. Claims here never authorize a graph or source action. */
export function workGraphCacheIdentity(userId: string, token: string | null): string {
  try {
    const encoded = token?.split('.')[1];
    if (!encoded) throw new Error('No claims');
    const claims: unknown = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    if (!claims || typeof claims !== 'object') throw new Error('Invalid claims');
    const values = claims as Record<string, unknown>;
    // Same precedence as src/utils/org-claim.ts. This is partitioning, not verification.
    const organization = ['custom:orgId', 'orgId', 'org_id', 'org', 'custom:org_id']
      .map((key) => values[key]).find((value) => typeof value === 'string' && value.trim());
    if (typeof organization === 'string') return JSON.stringify([userId, organization.trim(), values.iss ?? null]);
  } catch { /* No reliable organization: isolate this credential's local cache. */ }
  // Exact credential isolation, without a collision-prone hash or exposing the
  // token as a React key. Bounded in-memory bookkeeping; never persisted.
  if (!unscopedCredentials.has(token)) {
    if (unscopedCredentials.size >= 16) unscopedCredentials.delete(unscopedCredentials.keys().next().value!);
    unscopedCredentials.set(token, ++nextNamespace);
  }
  return JSON.stringify([userId, 'unscoped', unscopedCredentials.get(token)]);
}
