// test/server/health-cellid.test.js
//
// Cell-architecture Phase 1 — /health surfaces `cellId`.
//
// DistributedWebSocketServer.handleHealthCheck wraps the makeHealthHandler
// response adapter so the rendered body carries a top-level `cellId` field
// (from process.env.CELL_ID, or null when unset). This lets an operator / the
// cell router confirm which cell served a request straight off /health.
//
// server.ts doesn't export the class and boots on require, so — like
// health-endpoint.test.js — we exercise the exact adapter logic standalone.
// The injecting `json` adapter below is copied verbatim from
// handleHealthCheck so the contract is pinned.

const { makeHealthHandler } = require('@connorhoehn/service-runtime');

const ORIGINAL_CELL_ID = process.env.CELL_ID;
afterEach(() => {
    if (ORIGINAL_CELL_ID === undefined) delete process.env.CELL_ID;
    else process.env.CELL_ID = ORIGINAL_CELL_ID;
});

// Mirrors handleHealthCheck's adapter: resolves cellId from CELL_ID and merges
// it into the health body on json().
function makeHandler() {
    const cached = makeHealthHandler({
        service: 'gateway',
        version: '0.1.0',
        checks: [{ name: 'redis', check: async () => ({ ok: true, details: { redis: 'connected' } }) }],
    });
    return async function handleHealthCheck(req, res) {
        const cellId = (process.env.CELL_ID || '').trim() || null;
        const adapter = {
            status(code) { this._code = code; return this; },
            json(body) {
                const bodyWithCell = (body && typeof body === 'object')
                    ? { ...body, cellId }
                    : body;
                res.writeHead(this._code || 200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(bodyWithCell, null, 2));
                return this;
            },
        };
        await cached(req, adapter);
    };
}

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    return {
        calls,
        writeHead(status, headers) { calls.writeHead = { status, headers }; },
        end(body) { calls.body = body; },
    };
}

describe('GET /health — cellId field', () => {
    test('cellId reflects CELL_ID when set', async () => {
        process.env.CELL_ID = 'cell-a';
        const res = createStubResponse();
        await makeHandler()({}, res);
        const body = JSON.parse(res.calls.body);
        expect(body.cellId).toBe('cell-a');
        // Existing fields are preserved alongside the additive field.
        expect(body.service).toBe('gateway');
        expect(body.status).toBe('healthy');
        expect(Array.isArray(body.checks)).toBe(true);
    });

    test('cellId is null when CELL_ID is unset', async () => {
        delete process.env.CELL_ID;
        const res = createStubResponse();
        await makeHandler()({}, res);
        const body = JSON.parse(res.calls.body);
        expect(body).toHaveProperty('cellId', null);
    });

    test('cellId is null when CELL_ID is empty/whitespace', async () => {
        process.env.CELL_ID = '   ';
        const res = createStubResponse();
        await makeHandler()({}, res);
        const body = JSON.parse(res.calls.body);
        expect(body.cellId).toBeNull();
    });

    test('cellId is trimmed', async () => {
        process.env.CELL_ID = '  cell-b  ';
        const res = createStubResponse();
        await makeHandler()({}, res);
        const body = JSON.parse(res.calls.body);
        expect(body.cellId).toBe('cell-b');
    });
});
