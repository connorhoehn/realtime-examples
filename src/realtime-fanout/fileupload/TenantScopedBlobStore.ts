// src/realtime-fanout/fileupload/TenantScopedBlobStore.ts
//
// Blob storage for TENANT-SCOPED upload ids.
//
// The upload id this deployment mints is `<tenant>|<uuid>` (see
// distributed-core's `mintContentKey`) rather than a bare uuid, because a
// tenant that lives IN the key makes isolation structural: a read for the
// wrong tenant addresses a different partition, so there is nothing a future
// query can forget to filter. That is the whole reason the convention exists.
//
// It does mean the id contains a `|`, and the library's `sanitizeUploadId`
// strips every character outside [A-Za-z0-9_-] before building a path — which
// would silently FLATTEN `acme|<uuid>` to `acme<uuid>`. Flattening is not
// merely ugly, it is a collision: tenant `ac` + id `me…` and tenant `acme` +
// id `…` produce the same filename, so one tenant could be handed another
// tenant's bytes. (Path traversal is separately prevented, but a collision
// needs no traversal.)
//
// So the physical filename is the SHA-256 of the full scoped key. That is:
//   - injective for practical purposes — no two distinct keys collide, so the
//     tenant boundary survives the trip to disk intact;
//   - fixed-length and [0-9a-f] only — no traversal, no encoding surprises,
//     no filesystem-specific length or character limits;
//   - opaque — a directory listing of the blob root reveals neither tenant
//     names nor upload ids, which matters because the blob dir is a mounted
//     volume that operators and sidecars can see.
//
// The tenant is NOT used as a directory level. A per-tenant directory would
// leak the tenant list to anything that can readdir the blob root, and would
// tempt future code into path arithmetic on an attacker-influenced string.

import { createHash } from 'crypto';
import * as path from 'path';

import { FileBlobStore } from './FileBlobStore';

export class TenantScopedBlobStore extends FileBlobStore {
    /**
     * Physical path for a (possibly tenant-scoped) upload id.
     *
     * Overrides the library's sanitize-and-shard scheme; every read/write path
     * in FileBlobStore (putStream, stat, createReadStream, delete) routes
     * through here, so this single override covers the whole surface.
     */
    override pathFor(uploadId: string): string | null {
        if (typeof uploadId !== 'string' || uploadId.length === 0) return null;
        const digest = createHash('sha256').update(uploadId, 'utf8').digest('hex');
        // Two-char shard purely for inode density — a single directory holding
        // millions of entries is slow on most filesystems. Not a security
        // boundary; the digest already is one.
        const full = path.join(this.baseDir, digest.slice(0, 2), digest);

        // Defence in depth. The digest cannot contain a path separator, so
        // this can only fail if baseDir itself is malformed — but the check
        // costs nothing and the failure mode it guards is catastrophic.
        const resolvedBase = path.resolve(this.baseDir);
        const resolvedFull = path.resolve(full);
        if (!resolvedFull.startsWith(resolvedBase + path.sep)) return null;
        return full;
    }
}
