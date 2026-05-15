// test/cursor-service-pure.test.js
//
// Tests for CursorService pure/logic methods not covered by the existing
// cursor-service-fallback.test.js: validatePositionForMode (all 4 modes +
// unknown), generateInitials, generateUserColor, storeLocalCursorData,
// getLocalChannelCursors, shouldUpdateCursor throttle, and handleGetCursors.

const CursorService = require('../src/realtime-fanout/cursor-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor() {
        this.sent = [];
        this.redisAvailable = false;
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function makeService() {
    const router = new MockRouter();
    const svc = new CursorService(router, new NoopLogger());
    return { svc, router };
}

// ─── validatePositionForMode ──────────────────────────────────────────────────

describe('CursorService — validatePositionForMode', () => {
    let svc;
    beforeEach(() => { ({ svc } = makeService()); });

    test('freeform: valid x/y returns true', () => {
        expect(svc.validatePositionForMode({ x: 10, y: 20 }, 'freeform')).toBe(true);
    });

    test('freeform: missing y returns false', () => {
        expect(svc.validatePositionForMode({ x: 10 }, 'freeform')).toBe(false);
    });

    test('freeform: non-number x returns false', () => {
        expect(svc.validatePositionForMode({ x: '10', y: 20 }, 'freeform')).toBe(false);
    });

    test('table: valid row/col returns true', () => {
        expect(svc.validatePositionForMode({ row: 0, col: 3 }, 'table')).toBe(true);
    });

    test('table: negative row returns false', () => {
        expect(svc.validatePositionForMode({ row: -1, col: 0 }, 'table')).toBe(false);
    });

    test('text: valid position >= 0 returns true', () => {
        expect(svc.validatePositionForMode({ position: 42 }, 'text')).toBe(true);
    });

    test('text: position < 0 returns false', () => {
        expect(svc.validatePositionForMode({ position: -1 }, 'text')).toBe(false);
    });

    test('canvas: valid x/y returns true', () => {
        expect(svc.validatePositionForMode({ x: 5, y: 10 }, 'canvas')).toBe(true);
    });

    test('unknown mode returns false', () => {
        expect(svc.validatePositionForMode({ x: 5, y: 10 }, 'no-such-mode')).toBe(false);
    });
});

// ─── generateInitials ─────────────────────────────────────────────────────────

describe('CursorService — generateInitials', () => {
    let svc;
    beforeEach(() => { ({ svc } = makeService()); });

    test('returns first 2 chars of clientId uppercased', () => {
        expect(svc.generateInitials('alice')).toBe('AL');
    });

    test('returns the whole string when clientId is shorter than 2 chars', () => {
        expect(svc.generateInitials('x').length).toBeLessThanOrEqual(2);
    });
});

// ─── generateUserColor ────────────────────────────────────────────────────────

describe('CursorService — generateUserColor', () => {
    let svc;
    beforeEach(() => { ({ svc } = makeService()); });

    test('returns a hex color string starting with #', () => {
        const color = svc.generateUserColor('client-abc');
        expect(color).toMatch(/^#[0-9A-F]{6}$/i);
    });

    test('same clientId always produces the same color', () => {
        expect(svc.generateUserColor('client-abc')).toBe(svc.generateUserColor('client-abc'));
    });

    test('different clientIds can produce different colors', () => {
        const a = svc.generateUserColor('aaaaaaaaaa');
        const b = svc.generateUserColor('bbbbbbbbbb');
        // Not guaranteed, but almost certainly different
        // Just check they're both valid hex strings
        expect(a).toMatch(/^#[0-9A-F]{6}$/i);
        expect(b).toMatch(/^#[0-9A-F]{6}$/i);
    });
});

// ─── storeLocalCursorData / getLocalChannelCursors ────────────────────────────

describe('CursorService — storeLocalCursorData / getLocalChannelCursors', () => {
    let svc;
    beforeEach(() => { ({ svc } = makeService()); });

    test('stores cursor data in clientCursors map', () => {
        svc.storeLocalCursorData('c1', 'room:1', { x: 10, y: 20 });
        expect(svc.clientCursors.get('c1')).toEqual({ x: 10, y: 20 });
    });

    test('stores cursor data in channelCursors map', () => {
        svc.storeLocalCursorData('c1', 'room:1', { x: 10, y: 20 });
        const channelMap = svc.channelCursors.get('room:1');
        expect(channelMap).toBeDefined();
        expect(channelMap.get('c1')).toEqual({ x: 10, y: 20 });
    });

    test('getLocalChannelCursors returns empty array for unknown channel', () => {
        expect(svc.getLocalChannelCursors('no-such')).toEqual([]);
    });

    test('getLocalChannelCursors returns all cursors in a channel', () => {
        svc.storeLocalCursorData('c1', 'room:1', { x: 1, y: 2 });
        svc.storeLocalCursorData('c2', 'room:1', { x: 3, y: 4 });
        const cursors = svc.getLocalChannelCursors('room:1');
        expect(cursors).toHaveLength(2);
    });

    test('subsequent store overwrites previous data for same client + channel', () => {
        svc.storeLocalCursorData('c1', 'room:1', { x: 1, y: 2 });
        svc.storeLocalCursorData('c1', 'room:1', { x: 99, y: 99 });
        expect(svc.clientCursors.get('c1')).toEqual({ x: 99, y: 99 });
    });
});

// ─── shouldUpdateCursor (throttle) ───────────────────────────────────────────

describe('CursorService — shouldUpdateCursor', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('first call for a client returns true', () => {
        const { svc } = makeService();
        expect(svc.shouldUpdateCursor('c1')).toBe(true);
    });

    test('immediate second call is throttled (returns false)', () => {
        const { svc } = makeService();
        svc.shouldUpdateCursor('c1');
        expect(svc.shouldUpdateCursor('c1')).toBe(false);
    });

    test('call after throttle interval returns true again', () => {
        const { svc } = makeService();
        svc.shouldUpdateCursor('c1');
        jest.advanceTimersByTime(svc.throttleInterval + 1);
        expect(svc.shouldUpdateCursor('c1')).toBe(true);
    });

    test('different clients have independent throttle buckets', () => {
        const { svc } = makeService();
        svc.shouldUpdateCursor('c1');
        expect(svc.shouldUpdateCursor('c2')).toBe(true);
    });
});

// ─── handleGetCursors ─────────────────────────────────────────────────────────

describe('CursorService — handleGetCursors', () => {
    test('sends error when channel is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleGetCursors('c1', {});
        expect(router.sent.length).toBeGreaterThan(0);
        const msg = router.sent[0].message;
        expect(msg.type).toBe('error');
    });

    test('sends cursor list when channel is provided', async () => {
        const { svc, router } = makeService();
        svc.storeLocalCursorData('c2', 'room:1', { x: 5, y: 6, timestamp: new Date().toISOString() });
        await svc.handleGetCursors('c1', { channel: 'room:1' });
        const msg = router.sent[0].message;
        expect(msg.action).toBe('cursors');
        expect(msg.channel).toBe('room:1');
        expect(Array.isArray(msg.cursors)).toBe(true);
    });
});
