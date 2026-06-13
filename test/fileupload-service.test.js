// test/fileupload-service.test.js
//
// Unit tests for the gateway-native file-upload WS service
// (src/realtime-fanout/fileupload/FileUploadService.ts).
//
// Drives FileUploadService.handleAction with a fake message-router (captures
// per-client + per-channel frames), a real tmpdir-backed FileBlobStore, and
// an in-memory metadata repo stand-in — same hermetic DI pattern as
// active-calls-resume.test.js. Covers the request-upload → fileupload:url
// reply, the complete → fileupload:complete channel broadcast, cancel →
// fileupload:cancelled, the unknown-/wrong-status guards, and the
// declared-size-over-cap rejection.

'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');

const { FileUploadService } = require('../src/realtime-fanout/fileupload/FileUploadService');
const { FileBlobStore } = require('../src/realtime-fanout/fileupload/FileBlobStore');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// Fake router: records every sendToClient + sendToChannel call so the test
// can assert the exact frame shapes the hook depends on.
//
// `channels` is the user's authorized channel list (drives
// enforceChannelPermission via getClientData → userContext.channels). Defaults
// to ['room-1'] so the existing happy-path tests stay authorized; pass [] (or a
// disjoint list) to exercise the AUTHZ denial path.
function makeRouter(userId = 'alice', channels = ['room-1'], isAdmin = false) {
    return {
        toClient: [],
        toChannel: [],
        async sendToClient(clientId, message) {
            this.toClient.push({ clientId, message });
            return true;
        },
        async sendToChannel(channel, message, excludeClientId = null, opts = {}) {
            this.toChannel.push({ channel, message, excludeClientId, opts });
            return 1;
        },
        getUserIdForClient() {
            return userId;
        },
        // Required by enforceChannelPermission (reads clientData.userContext).
        getClientData() {
            return { userContext: { userId, channels, isAdmin } };
        },
    };
}

// In-memory metadata repo matching FileUploadMetadataRepository's surface.
function makeMetadataRepo(seed = {}) {
    const rows = new Map(Object.entries(seed));
    return {
        rows,
        async create(row) {
            rows.set(row.uploadId, {
                ...row,
                createdAt: row.createdAt || new Date().toISOString(),
            });
        },
        async get(uploadId) {
            return rows.has(uploadId) ? { ...rows.get(uploadId) } : null;
        },
        async updateStatus(uploadId, status, patch = {}) {
            const r = rows.get(uploadId);
            if (!r) return;
            rows.set(uploadId, { ...r, status, ...patch, updatedAt: new Date().toISOString() });
        },
    };
}

function makeService(overrides = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-svc-'));
    const router = overrides.router || makeRouter();
    const metadataRepo = overrides.metadataRepo || makeMetadataRepo();
    const blobStore = overrides.blobStore || new FileBlobStore({ baseDir: dir });
    const svc = new FileUploadService({
        messageRouter: router,
        logger: silentLogger(),
        blobStore,
        metadataRepo,
        publicBaseUrl: '',
        maxBytes: 1024,
    });
    return { svc, router, metadataRepo, blobStore, dir };
}

describe('FileUploadService.handleAction', () => {
    test('request-upload persists a pending row and replies fileupload:url', async () => {
        const { svc, router, metadataRepo } = makeService();

        await svc.handleAction('client-1', 'request-upload', {
            channel: 'room-1',
            id: 'up-123',
            filename: 'photo.png',
            size: 500,
            metadata: { caption: 'hi' },
        });

        // Pending row written with uploader resolved from the router.
        const row = await metadataRepo.get('up-123');
        expect(row).toMatchObject({
            uploadId: 'up-123',
            channel: 'room-1',
            uploader: 'alice',
            filename: 'photo.png',
            size: 500,
            status: 'pending',
            metadata: { caption: 'hi' },
        });

        // Reply frame shape — the hook resolves upload() on this.
        expect(router.toClient).toHaveLength(1);
        expect(router.toClient[0].clientId).toBe('client-1');
        expect(router.toClient[0].message).toMatchObject({
            type: 'fileupload:url',
            channel: 'room-1',
            id: 'up-123',
            uploadUrl: '/api/uploads/up-123',
        });
    });

    test('request-upload rejects a declared size over the cap with fileupload:failed', async () => {
        const { svc, router, metadataRepo } = makeService();

        await svc.handleAction('client-1', 'request-upload', {
            channel: 'room-1',
            id: 'up-big',
            filename: 'huge.bin',
            size: 99999, // > 1024 cap
        });

        expect(await metadataRepo.get('up-big')).toBeNull();
        expect(router.toClient[0].message).toMatchObject({
            type: 'fileupload:failed',
            id: 'up-big',
        });
        expect(router.toClient[0].message.error).toMatch(/exceeds/);
    });

    test('complete broadcasts fileupload:complete to the channel once bytes are uploaded', async () => {
        const seed = {
            'up-9': {
                uploadId: 'up-9', channel: 'room-1', uploader: 'alice',
                filename: 'doc.pdf', size: 42, status: 'uploaded', contentType: 'application/pdf',
            },
        };
        const { svc, router, metadataRepo } = makeService({ metadataRepo: makeMetadataRepo(seed) });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'up-9' });

        // Row flipped to completed.
        expect((await metadataRepo.get('up-9')).status).toBe('completed');

        // Broadcast (not a per-client send) with the download URL.
        expect(router.toChannel).toHaveLength(1);
        expect(router.toChannel[0].channel).toBe('room-1');
        expect(router.toChannel[0].message).toMatchObject({
            type: 'fileupload:complete',
            channel: 'room-1',
            id: 'up-9',
            downloadUrl: '/api/uploads/up-9',
            filename: 'doc.pdf',
            size: 42,
        });
    });

    test('complete before bytes land (status pending) fails instead of broadcasting', async () => {
        const seed = {
            'up-pending': {
                uploadId: 'up-pending', channel: 'room-1', uploader: 'alice',
                filename: 'x', size: 0, status: 'pending',
            },
        };
        const { svc, router } = makeService({ metadataRepo: makeMetadataRepo(seed) });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'up-pending' });

        expect(router.toChannel).toHaveLength(0);
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:failed', id: 'up-pending' });
    });

    test('complete on an unknown id fails (no broadcast)', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'nope' });
        expect(router.toChannel).toHaveLength(0);
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:failed', id: 'nope' });
    });

    test('cancel acks fileupload:cancelled, flips status, and deletes the blob', async () => {
        const seed = {
            'up-c': {
                uploadId: 'up-c', channel: 'room-1', uploader: 'alice',
                filename: 'x', size: 3, status: 'uploaded',
            },
        };
        const { svc, router, metadataRepo, blobStore } = makeService({ metadataRepo: makeMetadataRepo(seed) });
        // Pre-seed a blob on disk so we can assert deletion.
        await new Promise((resolve, reject) => {
            const { Readable } = require('stream');
            blobStore.putStream('up-c', Readable.from([Buffer.from('abc')]), 1024).then(resolve, reject);
        });
        expect(await blobStore.stat('up-c')).not.toBeNull();

        await svc.handleAction('client-1', 'cancel', { channel: 'room-1', id: 'up-c' });

        expect((await metadataRepo.get('up-c')).status).toBe('cancelled');
        expect(await blobStore.stat('up-c')).toBeNull();
        expect(router.toClient[0].message).toMatchObject({
            type: 'fileupload:cancelled', channel: 'room-1', id: 'up-c',
        });
    });

    test('cancel on an unknown id still acks (idempotent)', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('client-1', 'cancel', { channel: 'room-1', id: 'ghost' });
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:cancelled', id: 'ghost' });
    });

    test('unknown action fails', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('client-1', 'bogus', { channel: 'room-1', id: 'up-1' });
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:failed' });
        expect(router.toClient[0].message.error).toMatch(/Unknown fileupload action/);
    });

    test('invalid channel / id are rejected with fileupload:failed', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('client-1', 'request-upload', { channel: 'bad channel!', id: 'up-1', filename: 'f', size: 1 });
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:failed' });

        const { svc: svc2, router: router2 } = makeService();
        await svc2.handleAction('client-1', 'request-upload', { channel: 'room-1', id: '', filename: 'f', size: 1 });
        expect(router2.toClient[0].message).toMatchObject({ type: 'fileupload:failed' });
    });
});

// ---------------------------------------------------------------------------
// AUTHZ — the M3 chat-bug class (publisher authz decoupled from echo),
// reintroduced for fileupload. Before the fix, EVERY verb broadcast / mutated
// channel state with no permission check and the complete broadcast passed no
// publisherClientId (so the router's CRD publisher-role gate was skipped).
// ---------------------------------------------------------------------------
describe('FileUploadService channel authorization', () => {
    test('request-upload to an unauthorized channel is denied (no row, no url)', async () => {
        // User authorized only for room-1; attempts an upload to room-secret.
        const router = makeRouter('mallory', ['room-1']);
        const { svc, metadataRepo } = makeService({ router });

        await svc.handleAction('client-1', 'request-upload', {
            channel: 'room-secret',
            id: 'up-evil',
            filename: 'x.png',
            size: 10,
        });

        // No pending row created — the gate fired before persistence.
        expect(await metadataRepo.get('up-evil')).toBeNull();
        // No fileupload:url issued; the denial is surfaced as a failure frame.
        const urls = router.toClient.filter((c) => c.message.type === 'fileupload:url');
        expect(urls).toHaveLength(0);
        const failures = router.toClient.filter((c) => c.message.type === 'fileupload:failed');
        expect(failures.length).toBeGreaterThanOrEqual(1);
        expect(failures[0].message.code).toBe('AUTHZ_CHANNEL_DENIED');
    });

    test('complete on an unauthorized channel is denied (NO channel broadcast)', async () => {
        // The exploit: an attacker who is NOT a member of room-secret posts
        // `complete` for an uploaded row to force a fileupload:complete fan-out
        // (download URL) to that channel.
        const seed = {
            'up-secret': {
                uploadId: 'up-secret', channel: 'room-secret', uploader: 'victim',
                filename: 'leak.pdf', size: 9, status: 'uploaded',
            },
        };
        const router = makeRouter('mallory', ['room-1']); // not in room-secret
        const { svc } = makeService({ router, metadataRepo: makeMetadataRepo(seed) });

        await svc.handleAction('client-1', 'complete', { channel: 'room-secret', id: 'up-secret' });

        // The whole point: NO broadcast leaked to the channel.
        expect(router.toChannel).toHaveLength(0);
        const failures = router.toClient.filter((c) => c.message.type === 'fileupload:failed');
        expect(failures[0].message.code).toBe('AUTHZ_CHANNEL_DENIED');
    });

    test('authorized complete passes publisherClientId on the broadcast (router CRD gate fires)', async () => {
        const seed = {
            'up-ok': {
                uploadId: 'up-ok', channel: 'room-1', uploader: 'alice',
                filename: 'doc.pdf', size: 42, status: 'uploaded',
            },
        };
        const router = makeRouter('alice', ['room-1']);
        const { svc } = makeService({ router, metadataRepo: makeMetadataRepo(seed) });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'up-ok' });

        expect(router.toChannel).toHaveLength(1);
        // excludeClientId stays null (sender-echo); publisherClientId names the
        // authz subject so the router's publisher-role check runs.
        expect(router.toChannel[0].excludeClientId).toBeNull();
        expect(router.toChannel[0].opts).toMatchObject({ publisherClientId: 'client-1' });
    });

    test('admin / public channels bypass the membership list (authz still runs)', async () => {
        const router = makeRouter('op', [], false); // no channels but...
        const { svc, metadataRepo } = makeService({ router });
        // public: channels are open to any authed user.
        await svc.handleAction('client-1', 'request-upload', {
            channel: 'public:lobby', id: 'up-pub', filename: 'f', size: 1,
        });
        expect(await metadataRepo.get('up-pub')).not.toBeNull();
    });
});
