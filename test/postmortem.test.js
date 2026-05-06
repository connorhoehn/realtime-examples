// test/postmortem.test.js
//
// Tests for handlePostmortem and resolveCluster: wired/unwired cluster paths,
// snapshot success and failure, resolve-cluster error handling, and DI seams.

const { handlePostmortem, _internal: { resolveCluster } } = require('../src/observability/postmortem');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRes() {
    const res = {
        status: null,
        headers: null,
        body: null,
        writeHead: jest.fn((s, h) => { res.status = s; res.headers = h; }),
        end: jest.fn((b) => { res.body = b; }),
    };
    return res;
}

function parseBody(res) {
    return JSON.parse(res.body);
}

// ─── resolveCluster ───────────────────────────────────────────────────────────

describe('resolveCluster', () => {
    test('returns null when getRoomOwnershipService throws', async () => {
        const result = await resolveCluster({
            getRoomOwnershipService: async () => { throw new Error('bootstrap failed'); },
        });
        expect(result).toBeNull();
    });

    test('returns null when getRoomOwnershipService returns null', async () => {
        const result = await resolveCluster({
            getRoomOwnershipService: async () => null,
        });
        expect(result).toBeNull();
    });

    test('returns null when svc has no cluster property', async () => {
        const result = await resolveCluster({
            getRoomOwnershipService: async () => ({}),
        });
        expect(result).toBeNull();
    });

    test('returns null when cluster has no snapshot function (NullRoomOwnershipService)', async () => {
        const result = await resolveCluster({
            getRoomOwnershipService: async () => ({ cluster: { snapshot: 'not-a-function' } }),
        });
        expect(result).toBeNull();
    });

    test('returns the cluster object when it is wired with a snapshot function', async () => {
        const cluster = { snapshot: jest.fn().mockReturnValue({ membership: [] }) };
        const result = await resolveCluster({
            getRoomOwnershipService: async () => ({ cluster }),
        });
        expect(result).toBe(cluster);
    });
});

// ─── handlePostmortem — cluster not wired ────────────────────────────────────

describe('handlePostmortem — cluster not wired', () => {
    test('responds 200 with wired:false when resolveCluster returns null', async () => {
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => null,
            logger: new NoopLogger(),
        });
        expect(res.status).toBe(200);
        expect(parseBody(res)).toEqual({ error: 'cluster not wired', wired: false });
    });

    test('responds 200 with wired:false when resolveCluster throws', async () => {
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => { throw new Error('resolve error'); },
            logger: new NoopLogger(),
        });
        expect(res.status).toBe(200);
        expect(parseBody(res).wired).toBe(false);
    });

    test('works without a logger (no-op gracefully)', async () => {
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => null,
        });
        expect(res.status).toBe(200);
    });
});

// ─── handlePostmortem — snapshot success ─────────────────────────────────────

describe('handlePostmortem — snapshot success', () => {
    test('responds 200 with snapshot body when cluster is wired', async () => {
        const snapshot = { membership: ['node-1'], locks: [], metrics: {} };
        const cluster = { snapshot: jest.fn().mockReturnValue(snapshot) };
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => cluster,
        });
        expect(res.status).toBe(200);
        expect(parseBody(res)).toEqual(snapshot);
    });

    test('calls cluster.snapshot() exactly once', async () => {
        const cluster = { snapshot: jest.fn().mockReturnValue({}) };
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => cluster,
        });
        expect(cluster.snapshot).toHaveBeenCalledTimes(1);
    });

    test('Content-Type is application/json', async () => {
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => ({ snapshot: () => ({}) }),
        });
        expect(res.headers['Content-Type']).toBe('application/json');
    });
});

// ─── handlePostmortem — snapshot failure ─────────────────────────────────────

describe('handlePostmortem — snapshot failure', () => {
    test('responds 500 with wired:true when snapshot() throws', async () => {
        const cluster = { snapshot: jest.fn(() => { throw new Error('snapshot error'); }) };
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => cluster,
            logger: new NoopLogger(),
        });
        expect(res.status).toBe(500);
        const body = parseBody(res);
        expect(body.wired).toBe(true);
        expect(body.error).toContain('snapshot error');
    });

    test('responds 500 with non-Error throw stringified', async () => {
        const cluster = { snapshot: jest.fn(() => { throw 'raw string error'; }) };
        const res = makeRes();
        await handlePostmortem({}, res, {
            resolveCluster: async () => cluster,
        });
        expect(res.status).toBe(500);
        expect(parseBody(res).wired).toBe(true);
    });
});
