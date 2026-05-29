// realtime-fanout/crdt/adapters/index.ts
// Barrel for the gateway-side adapters that implement the
// `@connorhoehn/realtime-modules/server` SnapshotStore / MetadataStore /
// HotCache contracts using AWS-SDK + node-redis.

export { DdbSnapshotStore } from './DdbSnapshotStore';
export type { DdbSnapshotStoreOpts } from './DdbSnapshotStore';

export { OwnershipGatedSnapshotStore } from './OwnershipGatedSnapshotStore';
export type {
    OwnershipGatedSnapshotStoreOpts,
    IsLocalFn,
} from './OwnershipGatedSnapshotStore';

export { DdbMetadataStore } from './DdbMetadataStore';
export type { DdbMetadataStoreOpts } from './DdbMetadataStore';

export { RedisHotCache } from './RedisHotCache';
export type { RedisHotCacheOpts } from './RedisHotCache';

export { OwnershipGatedHotCache } from './OwnershipGatedHotCache';
export type {
    OwnershipGatedHotCacheOpts,
    IsLocalFn as HotCacheIsLocalFn,
} from './OwnershipGatedHotCache';
