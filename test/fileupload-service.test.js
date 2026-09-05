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

// Extract the server-minted storage id from the /api/uploads/<id> uploadUrl
// of the most recent fileupload:url reply.
function mintedIdFromUrlReply(router) {
    const urlReply = router.toClient.filter((c) => c.message.type === 'fileupload:url').pop();
    if (!urlReply) return null;
    const m = String(urlReply.message.uploadUrl).match(/\/api\/uploads\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
}

// Drive the real request-upload flow + simulate the HTTP PUT landing
// (status→uploaded) so the in-memory correlation map is populated the same way
// production populates it. Returns the client correlation id + minted storage
// id so the caller can drive complete/cancel + assert against the row.
async function requestAndLand(svc, router, metadataRepo, {
    clientId = 'client-1', channel = 'room-1', correlationId = 'corr-1',
    filename = 'doc.pdf', size = 42, contentType = 'application/pdf',
} = {}) {
    await svc.handleAction(clientId, 'request-upload', { channel, id: correlationId, filename, size });
    const mintedId = mintedIdFromUrlReply(router);
    // Simulate the HTTP PUT flipping the row to 'uploaded'.
    await metadataRepo.updateStatus(mintedId, 'uploaded', { size, contentType });
    return { clientId, channel, correlationId, mintedId };
}

// A transfer is channel state (realtime-modules, 2026-08-26): `request-upload`
// now broadcasts `fileupload:started` so every tab sees the row appear, not
// only the uploader's. Tests that care about the COMPLETION broadcast select
// it by type rather than counting everything on the channel — a raw count
// silently re-breaks every time the protocol grows.
const completions = (router) =>
    router.toChannel.filter((b) => b.message.type === 'fileupload:complete');

describe('FileUploadService.handleAction', () => {
    test('request-upload persists a pending row under a SERVER-minted id and echoes the correlation id', async () => {
        const { svc, router, metadataRepo } = makeService();

        await svc.handleAction('client-1', 'request-upload', {
            channel: 'room-1',
            id: 'client-correlation-123',
            filename: 'photo.png',
            size: 500,
            metadata: { caption: 'hi' },
        });

        // The storage key is NOT the client-supplied id — it's a minted UUID.
        expect(await metadataRepo.get('client-correlation-123')).toBeNull();
        const mintedId = mintedIdFromUrlReply(router);
        expect(mintedId).toBeTruthy();
        expect(mintedId).not.toBe('client-correlation-123');
        // RFC-4122 v4 shape (randomUUID).
        expect(mintedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

        // Pending row written under the minted id, with the correlation id
        // preserved for the wire.
        const row = await metadataRepo.get(mintedId);
        expect(row).toMatchObject({
            uploadId: mintedId,
            correlationId: 'client-correlation-123',
            channel: 'room-1',
            uploader: 'alice',
            filename: 'photo.png',
            size: 500,
            status: 'pending',
            metadata: { caption: 'hi' },
        });

        // Reply frame — `id` echoes the CLIENT correlation (hook resolves
        // upload() on it); uploadUrl points at the minted storage id.
        expect(router.toClient).toHaveLength(1);
        expect(router.toClient[0].clientId).toBe('client-1');
        expect(router.toClient[0].message).toMatchObject({
            type: 'fileupload:url',
            channel: 'room-1',
            id: 'client-correlation-123',
            uploadUrl: `/api/uploads/${mintedId}`,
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
        const { svc, router, metadataRepo } = makeService();
        const { correlationId, mintedId } = await requestAndLand(svc, router, metadataRepo, {
            correlationId: 'corr-9', filename: 'doc.pdf', size: 42,
        });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: correlationId });

        // Row (keyed by minted id) flipped to completed.
        expect((await metadataRepo.get(mintedId)).status).toBe('completed');

        // Broadcast with the download URL pointing at the minted storage id,
        // but the wire `id` echoing the client correlation id.
        // Started first, then complete: the channel watched the whole transfer.
        expect(router.toChannel.map((b) => b.message.type))
            .toEqual(['fileupload:started', 'fileupload:complete']);
        expect(completions(router)).toHaveLength(1);
        expect(completions(router)[0].channel).toBe('room-1');
        expect(completions(router)[0].message).toMatchObject({
            type: 'fileupload:complete',
            channel: 'room-1',
            id: 'corr-9',
            downloadUrl: `/api/uploads/${mintedId}`,
            filename: 'doc.pdf',
            size: 42,
        });
    });

    test('complete before bytes land (status pending) fails instead of broadcasting', async () => {
        const { svc, router } = makeService();
        // request-upload populates the correlation map but the row stays
        // 'pending' (no simulated PUT).
        await svc.handleAction('client-1', 'request-upload', {
            channel: 'room-1', id: 'corr-pending', filename: 'x', size: 0,
        });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'corr-pending' });

        // The started broadcast is legitimate — the transfer did begin. What
        // must not appear is a completion for bytes that never landed.
        expect(completions(router)).toHaveLength(0);
        const failures = router.toClient.filter((c) => c.message.type === 'fileupload:failed');
        expect(failures[0].message.id).toBe('corr-pending');
    });

    test('complete on an unknown id fails (no broadcast)', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: 'nope' });
        expect(router.toChannel).toHaveLength(0);
        expect(router.toClient[0].message).toMatchObject({ type: 'fileupload:failed', id: 'nope' });
    });

    test('cancel acks fileupload:cancelled, flips status, and deletes the blob', async () => {
        const { svc, router, metadataRepo, blobStore } = makeService();
        const { correlationId, mintedId } = await requestAndLand(svc, router, metadataRepo, {
            correlationId: 'corr-c', filename: 'x', size: 3,
        });
        // Pre-seed a blob on disk (under the minted id) so we can assert deletion.
        await new Promise((resolve, reject) => {
            const { Readable } = require('stream');
            blobStore.putStream(mintedId, Readable.from([Buffer.from('abc')]), 1024).then(resolve, reject);
        });
        expect(await blobStore.stat(mintedId)).not.toBeNull();

        await svc.handleAction('client-1', 'cancel', { channel: 'room-1', id: correlationId });

        expect((await metadataRepo.get(mintedId)).status).toBe('cancelled');
        expect(await blobStore.stat(mintedId)).toBeNull();
        const acks = router.toClient.filter((c) => c.message.type === 'fileupload:cancelled');
        expect(acks[0].message).toMatchObject({ channel: 'room-1', id: 'corr-c' });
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
        const router = makeRouter('alice', ['room-1']);
        const { svc, metadataRepo } = makeService({ router });
        const { correlationId } = await requestAndLand(svc, router, metadataRepo, {
            correlationId: 'corr-ok', filename: 'doc.pdf', size: 42,
        });

        await svc.handleAction('client-1', 'complete', { channel: 'room-1', id: correlationId });

        expect(completions(router)).toHaveLength(1);
        // excludeClientId stays null (sender-echo); publisherClientId names the
        // authz subject so the router's publisher-role check runs.
        expect(completions(router)[0].excludeClientId).toBeNull();
        expect(completions(router)[0].opts).toMatchObject({ publisherClientId: 'client-1' });
    });

    test('admin / public channels bypass the membership list (authz still runs)', async () => {
        const router = makeRouter('op', [], false); // no channels but...
        const { svc, router: r, metadataRepo } = makeService({ router });
        // public: channels are open to any authed user.
        await svc.handleAction('client-1', 'request-upload', {
            channel: 'public:lobby', id: 'corr-pub', filename: 'f', size: 1,
        });
        const mintedId = mintedIdFromUrlReply(r);
        expect(mintedId).toBeTruthy();
        expect(await metadataRepo.get(mintedId)).not.toBeNull();
    });
});

// ---------------------------------------------------------------------------
// OWNERSHIP — complete/cancel may only be driven by the user who requested
// the upload (the row.uploader). An authorized channel member must NOT be able
// to complete or cancel another member's in-flight upload.
// ---------------------------------------------------------------------------
describe('FileUploadService upload ownership', () => {
    // Two clients on the same authorized channel, different users. Mallory
    // tries to act on Alice's upload.
    function ownershipFixture() {
        // Single service instance; per-client uploader resolved by clientId.
        const userByClient = { 'alice-c': 'alice', 'mallory-c': 'mallory' };
        const router = {
            toClient: [],
            toChannel: [],
            async sendToClient(clientId, message) { this.toClient.push({ clientId, message }); return true; },
            async sendToChannel(channel, message, excludeClientId = null, opts = {}) {
                this.toChannel.push({ channel, message, excludeClientId, opts }); return 1;
            },
            getUserIdForClient(clientId) { return userByClient[clientId] || 'anonymous'; },
            getClientData(clientId) {
                return { userContext: { userId: userByClient[clientId] || 'anonymous', channels: ['room-1'], isAdmin: false } };
            },
        };
        return { ...makeService({ router }), router };
    }

    test('a non-owner cannot complete another user\'s upload', async () => {
        const { svc, router, metadataRepo } = ownershipFixture();
        // Alice requests + lands an upload (correlation 'a1').
        await svc.handleAction('alice-c', 'request-upload', { channel: 'room-1', id: 'a1', filename: 'secret.pdf', size: 5 });
        const mintedId = mintedIdFromUrlReply(router);
        await metadataRepo.updateStatus(mintedId, 'uploaded', { size: 5 });

        // Mallory (authorized for room-1) tries to complete using the SAME
        // correlation id. The correlation map is keyed by clientId, so Mallory
        // can't even resolve it → unknown upload (no broadcast). Belt:
        // ownership check also blocks it.
        router.toChannel.length = 0;
        await svc.handleAction('mallory-c', 'complete', { channel: 'room-1', id: 'a1' });
        expect(router.toChannel).toHaveLength(0);

        // The row is untouched (still uploaded, not completed).
        expect((await metadataRepo.get(mintedId)).status).toBe('uploaded');
    });

    test('ownership check blocks a non-owner even when the correlation resolves', async () => {
        // Force the cross-user case at the row level: a row owned by 'victim'
        // but completed by a client whose correlation maps to it. We exercise
        // the row.uploader !== caller branch directly by seeding the map via a
        // request-upload then rewriting the row's uploader.
        const { svc, router, metadataRepo } = ownershipFixture();
        await svc.handleAction('mallory-c', 'request-upload', { channel: 'room-1', id: 'm1', filename: 'f', size: 5 });
        const mintedId = mintedIdFromUrlReply(router);
        // Row now exists + correlation 'm1' → mintedId for mallory-c. Rewrite
        // the row so it's owned by 'victim' and bytes have landed.
        await metadataRepo.updateStatus(mintedId, 'uploaded', { size: 5 });
        const row = await metadataRepo.get(mintedId);
        metadataRepo.rows.set(mintedId, { ...row, uploader: 'victim' });

        router.toChannel.length = 0;
        await svc.handleAction('mallory-c', 'complete', { channel: 'room-1', id: 'm1' });

        // Denied: no broadcast, failure frame.
        expect(router.toChannel).toHaveLength(0);
        const failures = router.toClient.filter((c) => c.message.type === 'fileupload:failed');
        expect(failures.some((f) => /not the uploader/.test(f.message.error))).toBe(true);
        expect((await metadataRepo.get(mintedId)).status).toBe('uploaded');
    });

    test('a non-owner cannot cancel (delete) another user\'s upload', async () => {
        const { svc, router, metadataRepo, blobStore } = ownershipFixture();
        await svc.handleAction('mallory-c', 'request-upload', { channel: 'room-1', id: 'm2', filename: 'f', size: 3 });
        const mintedId = mintedIdFromUrlReply(router);
        await metadataRepo.updateStatus(mintedId, 'uploaded', { size: 3 });
        metadataRepo.rows.set(mintedId, { ...(await metadataRepo.get(mintedId)), uploader: 'victim' });
        await new Promise((resolve, reject) => {
            const { Readable } = require('stream');
            blobStore.putStream(mintedId, Readable.from([Buffer.from('abc')]), 1024).then(resolve, reject);
        });

        await svc.handleAction('mallory-c', 'cancel', { channel: 'room-1', id: 'm2' });

        // Blob NOT deleted, status NOT flipped — denied.
        expect(await blobStore.stat(mintedId)).not.toBeNull();
        expect((await metadataRepo.get(mintedId)).status).toBe('uploaded');
        const failures = router.toClient.filter((c) => c.message.type === 'fileupload:failed');
        expect(failures.some((f) => /not the uploader/.test(f.message.error))).toBe(true);
    });
});
