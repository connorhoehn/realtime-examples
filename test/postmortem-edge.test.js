'use strict';
// test/postmortem-edge.test.js
//
// Covers branches not reached by postmortem.test.js:
//   1. L50 default-arg branch 0: resolveCluster() called with no args → opts = {}
//   2. L51 binary-expr branch 1: no getRoomOwnershipService in opts → require fallback fires
//   3. L93 default-arg branch 0: handlePostmortem(req, res) with no 3rd arg → opts = {}
//   4. L107 if-false: resolveCluster throws + logger is null → if(logger && logger.warn) is false

// Mock the room-ownership-service so the require() inside resolveCluster (L51) doesn't
// attempt a real bootstrap. The module is lazy-required at runtime inside resolveCluster(),
// so jest.mock() here intercepts it.
jest.mock('../src/services/room-ownership-service', () => ({
    getRoomOwnershipService: jest.fn().mockResolvedValue(null),
}));

const { handlePostmortem, _internal: { resolveCluster } } = require('../src/observability/postmortem');

function makeRes() {
    const res = {
        status: null,
        headers: {},
        body: null,
        writeHead: jest.fn((s, h) => { res.status = s; res.headers = h; }),
        end: jest.fn((b) => { res.body = b; }),
    };
    return res;
}

// ── L50 default-arg + L51 binary-expr branch 1 ───────────────────────────────

describe('resolveCluster — no-args invocation (L50 default-arg, L51 require fallback)', () => {
    test('resolveCluster() with no args uses default {} opts and falls through to require fallback', async () => {
        // opts = {} (default) → opts.getRoomOwnershipService is undefined (falsy)
        // → L51 binary-expr branch 1 fires: getter = require(...).getRoomOwnershipService
        // The mocked module returns null → resolveCluster returns null (svc falsy guard at L62)
        const result = await resolveCluster();
        expect(result).toBeNull();

        const { getRoomOwnershipService } = require('../src/services/room-ownership-service');
        expect(getRoomOwnershipService).toHaveBeenCalled();
    });

    test('resolveCluster({}) with empty opts also uses the require fallback', async () => {
        jest.clearAllMocks();
        const result = await resolveCluster({});
        expect(result).toBeNull();

        const { getRoomOwnershipService } = require('../src/services/room-ownership-service');
        expect(getRoomOwnershipService).toHaveBeenCalled();
    });
});

// ── L93 default-arg branch 0 ──────────────────────────────────────────────────

describe('handlePostmortem — called with 2 args (L93 default-arg, opts = {})', () => {
    test('handlePostmortem(req, res) with no opts uses default {} and responds with wired:false', async () => {
        // 2-arg call → opts = {} (default) → no resolveCluster DI → calls real resolveCluster
        // which uses the mocked room-ownership-service (returns null) → responds wired:false
        const res = makeRes();
        // req can be a plain object — handlePostmortem only passes it to opts.resolveCluster or ignores it
        await handlePostmortem({}, res);
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ error: 'cluster not wired', wired: false });
    });
});

// ── L107 if-false: logger is null when resolveCluster throws ─────────────────

describe('handlePostmortem — L107 if(logger && logger.warn) false path', () => {
    test('no logger + resolveCluster throws → catch runs but logger check is false (no throw)', async () => {
        const res = makeRes();
        // resolveCluster DI throws → enters catch at L106
        // opts has no logger → logger = opts.logger || null → null
        // if (null && ...) → false → L107 branch 1 (false path) is exercised
        await handlePostmortem({}, res, {
            resolveCluster: async () => { throw new Error('resolve failed'); },
            // no logger property
        });
        // cluster was set to null in catch → writes 200 wired:false
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ error: 'cluster not wired', wired: false });
    });

    test('logger without .warn + resolveCluster throws → if(logger && logger.warn) false', async () => {
        const res = makeRes();
        // logger exists but has no .warn → logger.warn is undefined (falsy)
        // if (logger && undefined) → false
        const logger = { error: jest.fn() }; // no .warn
        await handlePostmortem({}, res, {
            resolveCluster: async () => { throw new Error('boom'); },
            logger,
        });
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body).wired).toBe(false);
    });
});
