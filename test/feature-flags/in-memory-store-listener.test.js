'use strict';
// test/feature-flags/in-memory-store-listener.test.js
//
// Unit tests for the InMemoryFeatureFlagStore change-listener surface added
// to power feature-flag:updated live pushes (un-betas useFeatureFlag).
//
// Contract:
//   - subscribe(listener) returns an unsubscribe fn
//   - set(name, evaluation) fires { name, evaluation } to all listeners
//   - delete(name) fires { name, evaluation: null } — but ONLY when the flag
//     actually existed (no-op delete = no emit)
//   - a throwing listener does not break the mutation path or starve siblings
//   - unsubscribe() removes the listener

const { InMemoryFeatureFlagStore } = require('../../src/feature-flags/InMemoryFeatureFlagStore');

describe('InMemoryFeatureFlagStore — change listeners', () => {
    it('set() fires a change with the new evaluation', () => {
        const store = new InMemoryFeatureFlagStore();
        const seen = [];
        store.subscribe((c) => seen.push(c));

        store.set('new-ui', { enabled: true, variant: 'b', metadata: { rollout: 50 } });

        expect(seen).toEqual([
            { name: 'new-ui', evaluation: { enabled: true, variant: 'b', metadata: { rollout: 50 } } },
        ]);
    });

    it('delete() of an existing flag fires evaluation:null', () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('kill-switch', { enabled: true });
        const seen = [];
        store.subscribe((c) => seen.push(c));

        store.delete('kill-switch');

        expect(seen).toEqual([{ name: 'kill-switch', evaluation: null }]);
    });

    it('delete() of a missing flag is a no-op (no emit)', () => {
        const store = new InMemoryFeatureFlagStore();
        const seen = [];
        store.subscribe((c) => seen.push(c));

        store.delete('never-existed');

        expect(seen).toEqual([]);
    });

    it('multiple listeners all receive the change', () => {
        const store = new InMemoryFeatureFlagStore();
        const a = jest.fn();
        const b = jest.fn();
        store.subscribe(a);
        store.subscribe(b);

        store.set('flag', { enabled: false });

        expect(a).toHaveBeenCalledWith({ name: 'flag', evaluation: { enabled: false } });
        expect(b).toHaveBeenCalledWith({ name: 'flag', evaluation: { enabled: false } });
    });

    it('unsubscribe() stops further deliveries', () => {
        const store = new InMemoryFeatureFlagStore();
        const listener = jest.fn();
        const off = store.subscribe(listener);

        store.set('flag', { enabled: true });
        off();
        store.set('flag', { enabled: false });

        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('a throwing listener does not break the mutation or starve siblings', () => {
        const store = new InMemoryFeatureFlagStore();
        const sibling = jest.fn();
        store.subscribe(() => { throw new Error('listener boom'); });
        store.subscribe(sibling);

        expect(() => store.set('flag', { enabled: true })).not.toThrow();
        // Mutation still applied.
        expect(store.size()).toBe(1);
        // Sibling still notified despite the earlier throw.
        expect(sibling).toHaveBeenCalledWith({ name: 'flag', evaluation: { enabled: true } });
    });
});
