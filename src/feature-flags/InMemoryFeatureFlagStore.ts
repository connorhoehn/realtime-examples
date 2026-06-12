// src/feature-flags/InMemoryFeatureFlagStore.ts
//
// Pattern 1 feature-flag store — in-process Map, no I/O. Suitable for
// single-node deployments and local dev. Seed from FEATURE_FLAGS_JSON env
// in server.ts bootstrap (see Step 4 in the feature-flag route spec).
//
// Pattern 2 (DDB / remote ConfigMap) can be wired in later by implementing
// the FeatureFlagStore interface from ./types.ts.

import type {
    FeatureFlagEvaluation,
    FeatureFlagContext,
    FeatureFlagChangeListener,
    ObservableFeatureFlagStore,
} from './types';

export class InMemoryFeatureFlagStore implements ObservableFeatureFlagStore {
    private readonly flags = new Map<string, FeatureFlagEvaluation>();
    private readonly listeners = new Set<FeatureFlagChangeListener>();

    /**
     * Subscribe to flag mutations. Returns an unsubscribe function. Used by
     * server.ts to broadcast `feature-flag:updated` frames to all connected
     * clients whenever a flag changes.
     */
    subscribe(listener: FeatureFlagChangeListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emit(name: string, evaluation: FeatureFlagEvaluation | null): void {
        for (const listener of this.listeners) {
            try {
                listener({ name, evaluation });
            } catch {
                // A misbehaving listener must not break the mutation path or
                // starve sibling listeners — swallow and continue.
            }
        }
    }

    set(name: string, evaluation: FeatureFlagEvaluation): void {
        this.flags.set(name, evaluation);
        this.emit(name, evaluation);
    }

    delete(name: string): void {
        const existed = this.flags.delete(name);
        // Only emit when something actually changed so listeners aren't woken
        // for no-op deletes.
        if (existed) this.emit(name, null);
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async evaluate(name: string, _ctx?: FeatureFlagContext): Promise<FeatureFlagEvaluation | null> {
        return this.flags.get(name) ?? null;
    }

    list(): Array<{ name: string } & FeatureFlagEvaluation> {
        return Array.from(this.flags.entries()).map(([name, evaluation]) => ({
            name,
            ...evaluation,
        }));
    }

    size(): number {
        return this.flags.size;
    }
}
