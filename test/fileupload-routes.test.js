// test/fileupload-routes.test.js
//
// Unit tests for the browser-facing file-upload HTTP surface
// (src/realtime-fanout/fileupload/upload-routes.ts):
//
//   PUT /api/uploads/:id  — stream body to blob dir (size-capped, 413 over)
//   GET /api/uploads/:id  — stream blob back with stored content metadata
//
// Drives handleUploadPut / handleUploadGet directly with a stub req
// (a Readable for PUT) + a Writable-backed stub res that captures the
// streamed bytes, a real tmpdir FileBlobStore, and an in-memory metadata
// repo — same hermetic DI pattern as active-calls-resume.test.js. The
// server.ts bearer-auth wrapper is exercised separately; these tests assume
// auth already resolved `authedUserId` (matching resume-route.ts's split).

'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { Readable, Writable } = require('stream');

const {
    matchUploadRoute,
    handleUploadPut,
    handleUploadGet,
} = require('../src/realtime-fanout/fileupload/upload-routes');
const { FileBlobStore } = require('../src/realtime-fanout/fileupload/FileBlobStore');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeMetadataRepo(seed = {}) {
    const rows = new Map(Object.entries(seed));
    return {
        rows,
        async create(row) { rows.set(row.uploadId, { ...row }); },
        async get(uploadId) { return rows.has(uploadId) ? { ...rows.get(uploadId) } : null; },
        async updateStatus(uploadId, status, patch = {}) {
            const r = rows.get(uploadId);
            if (!r) return;
            rows.set(uploadId, { ...r, status, ...patch });
        },
    };
}

// Stub req: a Readable carrying the PUT body + a headers bag.
function makeReq(body, headers = {}) {
    const r = body == null ? Readable.from([]) : Readable.from([Buffer.from(body)]);
    r.headers = headers;
    r.method = 'PUT';
    return r;
}

// Stub res: captures writeHead + collects piped/ended bytes. Doubles as a
// Writable so handleUploadGet can pipe the blob stream into it.
function makeRes() {
    const chunks = [];
    const res = new Writable({
        write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
    });
    res.statusCode = null;
    res.headers = null;
    res.headersSent = false;
    res.writeHead = function (status, headers) {
        res.statusCode = status;
        res.headers = headers || {};
        res.headersSent = true;
        return res;
    };
    // end(body?) — capture any non-streamed JSON body too.
    const origEnd = res.end.bind(res);
    res.end = function (body) {
        if (body != null) chunks.push(Buffer.from(body));
        return origEnd();
    };
    res.body = () => Buffer.concat(chunks);
    res.json = () => { try { return JSON.parse(res.body().toString('utf8')); } catch { return null; } };
    return res;
}

function makeDeps(seed, maxBytes = 1024) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-routes-'));
    return {
        blobStore: new FileBlobStore({ baseDir: dir }),
        metadataRepo: makeMetadataRepo(seed),
        maxBytes,
        logger: silentLogger(),
    };
}

function waitFinish(res) {
    return new Promise((resolve) => {
        if (res.writableFinished) { resolve(); return; }
        res.on('finish', resolve);
        res.on('close', resolve);
    });
}

describe('matchUploadRoute', () => {
    test('extracts the single path segment', () => {
        expect(matchUploadRoute('/api/uploads/abc-123')).toBe('abc-123');
        expect(matchUploadRoute('/api/uploads/abc-123?x=1')).toBe('abc-123');
    });
    test('rejects nested paths and non-matching prefixes', () => {
        expect(matchUploadRoute('/api/uploads/a/b')).toBeNull();
        expect(matchUploadRoute('/api/uploads/')).toBeNull();
        expect(matchUploadRoute('/api/other/x')).toBeNull();
    });
});

describe('PUT → GET roundtrip', () => {
    test('PUT lands bytes + flips status; GET streams them back with stored metadata', async () => {
        const deps = makeDeps({
            'up-1': { uploadId: 'up-1', channel: 'room-1', uploader: 'alice', filename: 'hi.txt', size: 0, status: 'pending' },
        });

        // PUT
        const putReq = makeReq('hello world', { 'content-type': 'text/plain' });
        const putRes = makeRes();
        await handleUploadPut(putReq, putRes, 'up-1', 'alice', deps);
        await waitFinish(putRes);

        expect(putRes.statusCode).toBe(200);
        expect(putRes.json()).toMatchObject({ uploadId: 'up-1', size: 11 });

        const row = await deps.metadataRepo.get('up-1');
        expect(row.status).toBe('uploaded');
        expect(row.size).toBe(11);
        expect(row.contentType).toBe('text/plain');

        // GET — as the uploader (alice).
        const getRes = makeRes();
        await handleUploadGet({ headers: {} }, getRes, 'up-1', 'alice', deps);
        await waitFinish(getRes);

        expect(getRes.statusCode).toBe(200);
        expect(getRes.headers['Content-Type']).toBe('text/plain');
        expect(getRes.headers['Content-Disposition']).toContain('hi.txt');
        expect(getRes.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(getRes.headers['Content-Security-Policy']).toContain('sandbox');
        expect(getRes.body().toString('utf8')).toBe('hello world');
    });
});

describe('PUT size cap', () => {
    test('a body over the cap returns 413 and leaves no usable blob', async () => {
        const deps = makeDeps({
            'up-big': { uploadId: 'up-big', channel: 'room-1', uploader: 'alice', filename: 'big', size: 0, status: 'pending' },
        }, 8); // 8-byte cap

        const putReq = makeReq('way too many bytes', { 'content-type': 'application/octet-stream' });
        const putRes = makeRes();
        await handleUploadPut(putReq, putRes, 'up-big', 'alice', deps);
        await waitFinish(putRes);

        expect(putRes.statusCode).toBe(413);
        expect(putRes.json().error.code).toBe('PAYLOAD_TOO_LARGE');
        // Status flipped to failed; blob unlinked.
        expect((await deps.metadataRepo.get('up-big')).status).toBe('failed');
        expect(await deps.blobStore.stat('up-big')).toBeNull();
    });
});

describe('PUT guards', () => {
    test('unknown id → 404', async () => {
        const deps = makeDeps({});
        const res = makeRes();
        await handleUploadPut(makeReq('x'), res, 'ghost', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe('UPLOAD_NOT_FOUND');
    });

    test('upload owned by another user → 403', async () => {
        const deps = makeDeps({
            'up-x': { uploadId: 'up-x', channel: 'room-1', uploader: 'bob', filename: 'f', size: 0, status: 'pending' },
        });
        const res = makeRes();
        await handleUploadPut(makeReq('x'), res, 'up-x', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('FORBIDDEN');
    });

    test('terminal (cancelled) upload → 409', async () => {
        const deps = makeDeps({
            'up-c': { uploadId: 'up-c', channel: 'room-1', uploader: 'alice', filename: 'f', size: 0, status: 'cancelled' },
        });
        const res = makeRes();
        await handleUploadPut(makeReq('x'), res, 'up-c', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(409);
    });
});

describe('GET guards', () => {
    test('unknown id → 404', async () => {
        const deps = makeDeps({});
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'ghost', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(404);
    });

    test('row exists but blob missing on disk → 404 (for the uploader)', async () => {
        const deps = makeDeps({
            'up-m': { uploadId: 'up-m', channel: 'room-1', uploader: 'alice', filename: 'f', size: 3, status: 'uploaded' },
        });
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'up-m', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe('BLOB_NOT_FOUND');
    });
});

describe('GET authorization (IDOR closure)', () => {
    // Seed an uploaded row + a real blob so a permitted caller would get 200.
    async function seededDeps(extra = {}) {
        const deps = makeDeps({
            'up-z': { uploadId: 'up-z', channel: 'room-1', uploader: 'alice', filename: 'doc.txt', size: 5, status: 'uploaded', contentType: 'text/plain' },
        });
        Object.assign(deps, extra);
        await deps.blobStore.putStream('up-z', Readable.from([Buffer.from('hello')]), 1024);
        await deps.metadataRepo.updateStatus('up-z', 'uploaded', { size: 5, contentType: 'text/plain' });
        return deps;
    }

    test('a non-uploader who is NOT a channel member is denied (403)', async () => {
        // No isChannelMember predicate wired → fail-closed for non-owners.
        const deps = await seededDeps();
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'up-z', 'mallory', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('FORBIDDEN');
    });

    test('a non-uploader who IS a channel member may download (200)', async () => {
        const deps = await seededDeps({
            isChannelMember: (userId, channel) => userId === 'bob' && channel === 'room-1',
        });
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'up-z', 'bob', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(200);
        expect(res.body().toString('utf8')).toBe('hello');
    });

    test('the uploader may always download even without the membership predicate (200)', async () => {
        const deps = await seededDeps();
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'up-z', 'alice', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(200);
    });

    test('anonymous (SKIP_AUTH dev) bypasses the check (200)', async () => {
        const deps = await seededDeps();
        const res = makeRes();
        await handleUploadGet({ headers: {} }, res, 'up-z', 'anonymous', deps);
        await waitFinish(res);
        expect(res.statusCode).toBe(200);
    });
});

describe('disconnect mid-upload tolerance', () => {
    test('a request stream that errors mid-PUT rejects cleanly (500, no lingering blob)', async () => {
        const deps = makeDeps({
            'up-d': { uploadId: 'up-d', channel: 'room-1', uploader: 'alice', filename: 'f', size: 0, status: 'pending' },
        }, 1024);

        // A source stream that emits one chunk then errors — models a client
        // socket dropping mid-upload. Guard with a `done` flag so the
        // pull-based read() emits the partial chunk exactly once before
        // destroying, rather than spinning and overrunning the cap.
        let emitted = false;
        const broken = new Readable({
            read() {
                if (emitted) return;
                emitted = true;
                this.push(Buffer.from('partial'));
                process.nextTick(() => this.destroy(new Error('socket hangup')));
            },
        });
        broken.headers = { 'content-type': 'application/octet-stream' };

        const res = makeRes();
        await handleUploadPut(broken, res, 'up-d', 'alice', deps);
        await waitFinish(res);

        expect(res.statusCode).toBe(500);
        // Partial blob must not linger.
        expect(await deps.blobStore.stat('up-d')).toBeNull();
    });
});

describe('document grant asset policy', () => {
    test('rejects a guessed asset in another document even for the same uploader', async () => {
        const deps = makeDeps({ asset: { uploadId: 'asset', channel: 'doc:other', uploader: 'alice', filename: 'a.png', size: 1, status: 'uploaded' } });
        deps.authorizeUpload = jest.fn(async () => false);
        const get = makeRes();
        await handleUploadGet({ headers: {} }, get, 'asset', 'alice', deps);
        expect(get.statusCode).toBe(403);
        const put = makeRes();
        await handleUploadPut(makeReq('x'), put, 'asset', 'alice', deps);
        expect(put.statusCode).toBe(403);
        expect(await deps.blobStore.stat('asset')).toBeNull();
        fs.rmSync(deps.blobStore.baseDir, { recursive: true, force: true });
    });
    test('verified document reader reloads image without live socket membership', async () => {
        const deps = makeDeps({ asset: { uploadId: 'asset', channel: 'doc:one', uploader: 'alice', filename: 'a.png', size: 1, status: 'pending' } });
        await handleUploadPut(makeReq('image-bytes'), makeRes(), 'asset', 'alice', deps);
        deps.authorizeUpload = jest.fn(async (_row, operation) => operation === 'read');
        deps.isChannelMember = jest.fn(() => false);
        const get = makeRes();
        await handleUploadGet({ headers: {} }, get, 'asset', 'bob', deps);
        await waitFinish(get);
        expect(get.statusCode).toBe(200);
        expect(get.body().toString()).toBe('image-bytes');
        expect(deps.isChannelMember).not.toHaveBeenCalled();
        fs.rmSync(deps.blobStore.baseDir, { recursive: true, force: true });
    });
});
