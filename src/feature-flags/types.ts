// src/feature-flags/types.ts
//
// Minimal feature-flag store contract used by the
// GET /api/feature-flags/:name route (powers realtime-modules' useFeatureFlag
// hook). Pattern 1 = InMemoryFeatureFlagStore (shipped here). Pattern 2
// (DDB / ConfigMap) can be wired in later by implementing FeatureFlagStore
// and passing it as `deps.featureFlags` in server.ts.

export interface FeatureFlagEvaluation {
    enabled: boolean;
    variant?: string;
    metadata?: Record<string, unknown>;
}

export interface FeatureFlagContext {
    userId?: string;
    // future: tenantId, region, etc.
}

export interface FeatureFlagStore {
    evaluate(name: string, ctx?: FeatureFlagContext): Promise<FeatureFlagEvaluation | null>;
}
