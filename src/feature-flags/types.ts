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

/**
 * A flag change event, emitted by stores that support live update pushes.
 * `evaluation` is `null` when the flag was deleted (callers should treat a
 * deleted flag as disabled, i.e. broadcast `{ enabled: false }`).
 */
export interface FeatureFlagChange {
    name: string;
    evaluation: FeatureFlagEvaluation | null;
}

export type FeatureFlagChangeListener = (change: FeatureFlagChange) => void;

/**
 * Optional capability layered on top of FeatureFlagStore. Stores that mutate
 * in-process (e.g. InMemoryFeatureFlagStore) implement this so server.ts can
 * subscribe and broadcast `feature-flag:updated` frames to all connected
 * clients whenever a flag is set or deleted. Remote/poll-based stores can omit
 * it — the live-push wiring degrades gracefully (it checks `typeof
 * store.subscribe === 'function'` before subscribing).
 */
export interface ObservableFeatureFlagStore extends FeatureFlagStore {
    /**
     * Register a change listener. Returns an unsubscribe function. Listeners
     * fire synchronously after each `set`/`delete` mutation.
     */
    subscribe(listener: FeatureFlagChangeListener): () => void;
}
