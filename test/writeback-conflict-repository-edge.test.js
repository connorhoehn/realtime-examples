'use strict';
// test/writeback-conflict-repository-edge.test.js
//
// Covers branches not reached by writeback-repositories.test.js:
//   1. Constructor with no args → opts = {} default used, createDynamoClient() called
//   2. Constructor with {} → client omitted, createDynamoClient() called
//   3. listOpen  → DDB returns object without Items key → returns []
//   4. listByDocument → DDB returns object without Items key → returns []

const { WriteBackConflictRepository } = require('../src/sync/writeback-conflict-repository');

// ─── constructor default args ─────────────────────────────────────────────────

describe('WriteBackConflictRepository — constructor defaults', () => {
    test('constructs without arguments — uses createDynamoClient() and console', () => {
        // Calling with no args exercises the `= {}` default-arg branch and the
        // `opts.client || createDynamoClient()` fallback branch.
        expect(() => new WriteBackConflictRepository()).not.toThrow();
    });

    test('constructs with empty opts — no client provided → createDynamoClient() called', () => {
        expect(() => new WriteBackConflictRepository({})).not.toThrow();
    });

    test('constructs with only a logger — no client → createDynamoClient() called', () => {
        const logger = { info() {}, warn() {}, error() {} };
        const repo = new WriteBackConflictRepository({ logger });
        expect(repo.logger).toBe(logger);
    });
});

// ─── listOpen / listByDocument — undefined Items ─────────────────────────────

describe('WriteBackConflictRepository — listOpen undefined Items', () => {
    test('returns [] when DDB result has no Items key', async () => {
        const client = { send: jest.fn().mockResolvedValue({}) }; // no Items
        const repo = new WriteBackConflictRepository({ client });
        const result = await repo.listOpen();
        expect(result).toEqual([]);
    });

    test('returns [] when DDB result.Items is undefined explicitly', async () => {
        const client = { send: jest.fn().mockResolvedValue({ Items: undefined }) };
        const repo = new WriteBackConflictRepository({ client });
        const result = await repo.listOpen();
        expect(result).toEqual([]);
    });
});

describe('WriteBackConflictRepository — listByDocument undefined Items', () => {
    test('returns [] when DDB result has no Items key', async () => {
        const client = { send: jest.fn().mockResolvedValue({}) }; // no Items
        const repo = new WriteBackConflictRepository({ client });
        const result = await repo.listByDocument('doc-1');
        expect(result).toEqual([]);
    });

    test('returns [] when DDB result.Items is undefined explicitly', async () => {
        const client = { send: jest.fn().mockResolvedValue({ Items: undefined }) };
        const repo = new WriteBackConflictRepository({ client });
        const result = await repo.listByDocument('doc-1');
        expect(result).toEqual([]);
    });
});
