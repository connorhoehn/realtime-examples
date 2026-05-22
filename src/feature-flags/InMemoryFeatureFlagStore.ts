// src/feature-flags/InMemoryFeatureFlagStore.ts
//
// Pattern 1 feature-flag store — in-process Map, no I/O. Suitable for
// single-node deployments and local dev. Seed from FEATURE_FLAGS_JSON env
// in server.ts bootstrap (see Step 4 in the feature-flag route spec).
//
// Pattern 2 (DDB / remote ConfigMap) can be wired in later by implementing
// the FeatureFlagStore interface from ./types.ts.

import type { FeatureFlagEvaluation, FeatureFlagContext, FeatureFlagStore } from './types';

export class InMemoryFeatureFlagStore implements FeatureFlagStore {
    private readonly flags = new Map<string, FeatureFlagEvaluation>();

    set(name: string, evaluation: FeatureFlagEvaluation): void {
        this.flags.set(name, evaluation);
    }

    delete(name: string): void {
        this.flags.delete(name);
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
