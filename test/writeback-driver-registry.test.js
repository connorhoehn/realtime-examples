// test/writeback-driver-registry.test.js
//
// Tiny coverage for the in-memory WriteBackDriverRegistry. Other agents
// build connector-specific drivers and register them at bootstrap;
// these tests pin the registry contract.

const { InMemoryWriteBackDriverRegistry } = require('../src/sync/writeback-driver-registry');
const { DefaultStubWriteBackDriver } = require('../src/sync/default-writeback-driver');

describe('InMemoryWriteBackDriverRegistry', () => {
    test('register + get round-trips a driver by kind', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        const drv = { kind: 'google-drive', push: async () => ({ status: 'ack' }) };
        reg.register(drv);
        expect(reg.get('google-drive')).toBe(drv);
        expect(reg.get('s3')).toBeNull();
    });

    test('list() enumerates registered kinds', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        reg.register({ kind: 'google-drive', push: async () => ({ status: 'ack' }) });
        reg.register({ kind: 's3', push: async () => ({ status: 'ack' }) });
        expect(reg.list().sort()).toEqual(['google-drive', 's3']);
    });

    test('register replaces on duplicate kind (last wins)', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        const a = { kind: 'k', push: jest.fn() };
        const b = { kind: 'k', push: jest.fn() };
        reg.register(a);
        reg.register(b);
        expect(reg.get('k')).toBe(b);
        expect(reg.list()).toEqual(['k']);
    });

    test('register validates required fields', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        expect(() => reg.register(null)).toThrow(/driver/);
        expect(() => reg.register({})).toThrow(/kind/);
        expect(() => reg.register({ kind: 'x' })).toThrow(/push/);
    });

    test('clear() empties the registry', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        reg.register({ kind: 'k', push: jest.fn() });
        reg.clear();
        expect(reg.list()).toEqual([]);
    });

    test('DefaultStubWriteBackDriver is registry-compatible', () => {
        const reg = new InMemoryWriteBackDriverRegistry();
        const stub = new DefaultStubWriteBackDriver({ logger: { info() {}, warn() {} } });
        // Re-tag it under a real source kind for routing tests.
        reg.register(Object.assign(stub, { kind: 'local' }));
        expect(reg.get('local')).toBe(stub);
    });
});
