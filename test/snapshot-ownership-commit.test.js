const Y = require('yjs');
const { SnapshotManager } = require('@connorhoehn/realtime-modules/server');
const { OwnershipGatedSnapshotStore, snapshotOwnerIsLocal } = require('../src/realtime-fanout/crdt/adapters/OwnershipGatedSnapshotStore');

test.each(['not-owner', 'predicate-error', 'unknown', 'bootstrap-pending', 'bootstrap-failed'])('a %s snapshot cannot acknowledge a named save or clear dirty state', async reason => {
    let owner = false;
    const ydoc = new Y.Doc();
    ydoc.getText('content').insert(0, 'Uncommitted edit');
    const state = { ydoc, hydrated: true, operationsSinceSnapshot: 1 };
    const inner = { putSnapshot: jest.fn(async () => {}), getLatestSnapshot: async () => null,
        listVersions: async () => [], getVersion: async () => null };
    const service = { isEnabled: () => owner || reason !== 'bootstrap-failed', getOwner: () => {
        if (owner) return { isLocal: true };
        if (reason === 'predicate-error') throw new Error('ownership unavailable');
        return reason === 'unknown' ? null : { isLocal: false };
    } };
    const store = new OwnershipGatedSnapshotStore({ inner, isLocal: () => snapshotOwnerIsLocal(
        !owner && reason === 'bootstrap-pending' ? null : service, 'document', true,
    ) });
    const manager = new SnapshotManager({ snapshotStore: store, hotCache: null,
        logger: { info() {}, error() {} }, getChannelState: () => state });
    try {
        await expect(manager.handleSaveVersion('document', 'Checkpoint', 'actor')).rejects.toThrow(/owner/i);
        expect(inner.putSnapshot).not.toHaveBeenCalled();
        expect(state.operationsSinceSnapshot).toBe(1);
        // The existing library's periodic loop handles rejection and keeps the edit dirty.
        await manager.writePeriodicSnapshots(new Map([['document', state]]));
        expect(state.operationsSinceSnapshot).toBe(1);
        owner = true;
        await expect(manager.handleSaveVersion('document', 'Checkpoint', 'actor')).resolves.toMatchObject({ name: 'Checkpoint' });
        expect(inner.putSnapshot).toHaveBeenCalledTimes(1);
        expect(state.operationsSinceSnapshot).toBe(0);
    } finally { ydoc.destroy(); }
});

test('explicitly disabled routing permits a single-node save before bootstrap', () => {
    expect(snapshotOwnerIsLocal(null, 'document', false)).toBe(true);
});
