// test/ddb-table-name.test.js
//
// Tests for tableName: no-prefix passthrough, prefix prepend, and empty prefix.

const { tableName } = require('../src/lib/ddb-table-name');

const ORIGINAL_PREFIX = process.env.DDB_TABLE_PREFIX;

afterEach(() => {
    if (ORIGINAL_PREFIX === undefined) {
        delete process.env.DDB_TABLE_PREFIX;
    } else {
        process.env.DDB_TABLE_PREFIX = ORIGINAL_PREFIX;
    }
});

describe('tableName', () => {
    test('returns bare name when DDB_TABLE_PREFIX is unset', () => {
        delete process.env.DDB_TABLE_PREFIX;
        expect(tableName('Messages')).toBe('Messages');
    });

    test('prepends prefix when DDB_TABLE_PREFIX is set', () => {
        process.env.DDB_TABLE_PREFIX = 'gw_';
        expect(tableName('Messages')).toBe('gw_Messages');
    });

    test('empty prefix is equivalent to no prefix', () => {
        process.env.DDB_TABLE_PREFIX = '';
        expect(tableName('Messages')).toBe('Messages');
    });

    test('prefix is applied to every distinct table name', () => {
        process.env.DDB_TABLE_PREFIX = 'test_';
        expect(tableName('Sessions')).toBe('test_Sessions');
        expect(tableName('Runs')).toBe('test_Runs');
    });
});
