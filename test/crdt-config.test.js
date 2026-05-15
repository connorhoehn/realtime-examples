'use strict';

// crdt-config.test.js
// Tests for src/services/crdt/config.js
// All constants are read at module-load time, so env-var tests must use
// jest.resetModules() + require() after setting the env var.

beforeEach(() => {
    jest.resetModules();
});

afterEach(() => {
    delete process.env.SNAPSHOT_DEBOUNCE_MS;
    delete process.env.SNAPSHOT_INTERVAL_MS;
    delete process.env.IDLE_EVICTION_MS;
    delete process.env.DYNAMODB_CRDT_TABLE;
    delete process.env.DYNAMODB_DOCUMENTS_TABLE;
    delete process.env.DDB_TABLE_PREFIX;
    delete process.env.EVENT_BUS_NAME;
});

// ---------------------------------------------------------------------------
// Timing / batching
// ---------------------------------------------------------------------------

test('1. SNAPSHOT_DEBOUNCE_MS defaults to 5000', () => {
    const { SNAPSHOT_DEBOUNCE_MS } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOT_DEBOUNCE_MS).toBe(5000);
});

test('2. SNAPSHOT_DEBOUNCE_MS reads from env var', () => {
    process.env.SNAPSHOT_DEBOUNCE_MS = '1000';
    const { SNAPSHOT_DEBOUNCE_MS } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOT_DEBOUNCE_MS).toBe(1000);
});

test('3. SNAPSHOT_INTERVAL_MS defaults to 300000', () => {
    const { SNAPSHOT_INTERVAL_MS } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOT_INTERVAL_MS).toBe(300000);
});

test('4. IDLE_EVICTION_MS defaults to 600000', () => {
    const { IDLE_EVICTION_MS } = require('../src/realtime-fanout/crdt/config');
    expect(IDLE_EVICTION_MS).toBe(600000);
});

test('5. AWARENESS_BATCH_WINDOW_MS is 50 (static)', () => {
    const { AWARENESS_BATCH_WINDOW_MS } = require('../src/realtime-fanout/crdt/config');
    expect(AWARENESS_BATCH_WINDOW_MS).toBe(50);
});

test('6. OPERATION_BATCH_WINDOW_MS is 10 (static)', () => {
    const { OPERATION_BATCH_WINDOW_MS } = require('../src/realtime-fanout/crdt/config');
    expect(OPERATION_BATCH_WINDOW_MS).toBe(10);
});

test('7. OPERATIONS_BEFORE_SNAPSHOT is 50 (static)', () => {
    const { OPERATIONS_BEFORE_SNAPSHOT } = require('../src/realtime-fanout/crdt/config');
    expect(OPERATIONS_BEFORE_SNAPSHOT).toBe(50);
});

// ---------------------------------------------------------------------------
// DynamoDB table names
// ---------------------------------------------------------------------------

test('8. SNAPSHOTS_TABLE defaults to "crdt-snapshots" when no prefix', () => {
    const { SNAPSHOTS_TABLE } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOTS_TABLE).toBe('crdt-snapshots');
});

test('9. SNAPSHOTS_TABLE uses DYNAMODB_CRDT_TABLE env var', () => {
    process.env.DYNAMODB_CRDT_TABLE = 'my-custom-crdt';
    const { SNAPSHOTS_TABLE } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOTS_TABLE).toBe('my-custom-crdt');
});

test('10. SNAPSHOTS_TABLE prepends DDB_TABLE_PREFIX', () => {
    process.env.DDB_TABLE_PREFIX = 'wsg_';
    const { SNAPSHOTS_TABLE } = require('../src/realtime-fanout/crdt/config');
    expect(SNAPSHOTS_TABLE).toBe('wsg_crdt-snapshots');
});

test('11. DOCUMENTS_TABLE defaults to "crdt-documents"', () => {
    const { DOCUMENTS_TABLE } = require('../src/realtime-fanout/crdt/config');
    expect(DOCUMENTS_TABLE).toBe('crdt-documents');
});

// ---------------------------------------------------------------------------
// TTL values
// ---------------------------------------------------------------------------

test('12. TTL_30_DAYS_SEC equals 2592000 (30*24*60*60)', () => {
    const { TTL_30_DAYS_SEC } = require('../src/realtime-fanout/crdt/config');
    expect(TTL_30_DAYS_SEC).toBe(2592000);
});

test('13. TTL_90_DAYS_SEC equals 7776000 (90*24*60*60)', () => {
    const { TTL_90_DAYS_SEC } = require('../src/realtime-fanout/crdt/config');
    expect(TTL_90_DAYS_SEC).toBe(7776000);
});

// ---------------------------------------------------------------------------
// EventBridge
// ---------------------------------------------------------------------------

test('14. EVENT_BUS_NAME defaults to "social-events"', () => {
    const { EVENT_BUS_NAME } = require('../src/realtime-fanout/crdt/config');
    expect(EVENT_BUS_NAME).toBe('social-events');
});

// ---------------------------------------------------------------------------
// TYPE_ICONS
// ---------------------------------------------------------------------------

test('15. TYPE_ICONS has the 7 expected keys', () => {
    const { TYPE_ICONS } = require('../src/realtime-fanout/crdt/config');
    const expectedKeys = ['meeting', 'sprint', 'design', 'project', 'decision', 'retro', 'custom'];
    expect(Object.keys(TYPE_ICONS)).toEqual(expect.arrayContaining(expectedKeys));
    expect(Object.keys(TYPE_ICONS)).toHaveLength(expectedKeys.length);
});
