'use strict';
// test/writeback-event-repository-edge.test.js
//
// Covers branches not reached by writeback-repositories.test.js:
//   1. toAttr — non-object fallthrough (L42 branch 1): function value → String(val)
//   2. toAttr — nested null property skipped (L46 branch 1): toAttr(null)=undefined → if(attr) false
//   3. fromAttr — undefined attr returns undefined (L54 branch 0)
//   4. fromAttr — { NULL: true } returns null (L58 branch 0)
//   5. fromAttr — unrecognized type returns undefined (L60 branch 1)
//   6. Constructor with no args — uses default {} (L88 default-arg branch 0)
//   7. Constructor without client — calls createDynamoClient() (L89 binary-expr branch 1)
//   8. listByStatus — result.Items undefined → returns [] (L189 branch 1)
//   9. listByDocument — result.Items undefined → returns [] (L206 branch 1)

const {
    WriteBackEventRepository,
    marshallItem,
    unmarshallItem,
    __test__,
} = require('../src/sync/writeback-event-repository');

const { marshallItem: m, unmarshallItem: u } = __test__ || { marshallItem, unmarshallItem };

// ─── toAttr edge types ────────────────────────────────────────────────────────

describe('marshallItem — toAttr edge types', () => {
    test('function value falls through to String(val) (L42 branch 1)', () => {
        const fn = function myFunc() {};
        const result = m({ fn });
        // A function is not string/number/boolean/array/object → String(fn) used
        expect(result.fn).toEqual({ S: String(fn) });
    });

    test('nested null value is skipped — toAttr(null)=undefined, if(attr) false (L46 branch 1)', () => {
        const result = m({ obj: { key: null, name: 'kept' } });
        // { key: null } marshalls the object: toAttr(null) = undefined → skipped
        const inner = result.obj.M;
        expect(inner.key).toBeUndefined(); // null was skipped
        expect(inner.name).toEqual({ S: 'kept' });
    });

    test('top-level null value is omitted from output (toAttr(null) = undefined, marshallItem filters)', () => {
        const result = m({ a: 'hello', b: null });
        expect(result.a).toEqual({ S: 'hello' });
        expect(result.b).toBeUndefined(); // null → undefined → filtered out
    });
});

// ─── fromAttr edge cases ──────────────────────────────────────────────────────

describe('unmarshallItem — fromAttr edge cases', () => {
    test('undefined attr value produces undefined in output (L54 branch 0)', () => {
        // Pass a raw item with an undefined-valued attribute
        const result = u({ key: undefined });
        expect(result.key).toBeUndefined();
    });

    test('{ NULL: true } attr returns null (L58 branch 0)', () => {
        const result = u({ key: { NULL: true } });
        expect(result.key).toBeNull();
    });

    test('unrecognized attr type returns undefined (L60 branch 1)', () => {
        // An attr object with no known DynamoDB type key
        const result = u({ key: {} });
        expect(result.key).toBeUndefined();
    });

    test('attr with an unknown key (e.g. { X: 42 }) returns undefined', () => {
        const result = u({ key: { X: 'unexpected' } });
        expect(result.key).toBeUndefined();
    });
});

// ─── constructor defaults ─────────────────────────────────────────────────────

describe('WriteBackEventRepository — constructor defaults', () => {
    test('no args constructor — uses default {} opts and createDynamoClient()', () => {
        expect(() => new WriteBackEventRepository()).not.toThrow();
    });

    test('empty opts object — no client provided → createDynamoClient() called', () => {
        expect(() => new WriteBackEventRepository({})).not.toThrow();
    });
});

// ─── listByStatus / listByDocument — undefined Items ─────────────────────────

describe('WriteBackEventRepository — undefined Items in query result', () => {
    test('listByStatus returns [] when result has no Items key (L189 branch 1)', async () => {
        const client = { send: jest.fn().mockResolvedValue({}) };
        const repo = new WriteBackEventRepository({ client });
        const result = await repo.listByStatus('failed');
        expect(result).toEqual([]);
    });

    test('listByDocument returns [] when result has no Items key (L206 branch 1)', async () => {
        const client = { send: jest.fn().mockResolvedValue({}) };
        const repo = new WriteBackEventRepository({ client });
        const result = await repo.listByDocument('doc-1');
        expect(result).toEqual([]);
    });

    test('listByStatus returns [] when Items is explicitly undefined', async () => {
        const client = { send: jest.fn().mockResolvedValue({ Items: undefined }) };
        const repo = new WriteBackEventRepository({ client });
        const result = await repo.listByStatus('pending');
        expect(result).toEqual([]);
    });
});
