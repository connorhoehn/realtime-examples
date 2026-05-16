// test/writeback-types.test.js
//
// Unit tests for isWriteBackChange() — the runtime validator that guards
// the dispatcher's persistence boundary. Called at src/sync/writeback-dispatcher.ts:269
// before any row is written to DDB.

'use strict';

const { isWriteBackChange, VALID_CHANGE_KINDS } = require('../src/sync/writeback-types');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function valid(overrides = {}) {
    return {
        documentId:   'doc-1',
        sourceId:     'src-1',
        sourcePath:   'path/to/doc.md',
        changeKind:   'edit',
        payload:      { op: 'replace', path: '/title', value: 'Hi' },
        baseRevision: 'rev-1',
        at:           '2026-05-16T00:00:00.000Z',
        ...overrides,
    };
}

// ─── Happy path ───────────────────────────────────────────────────────────────

describe('isWriteBackChange — valid inputs', () => {
    test('returns true for a fully-populated valid change', () => {
        expect(isWriteBackChange(valid())).toBe(true);
    });

    test('returns true when baseRevision is null', () => {
        expect(isWriteBackChange(valid({ baseRevision: null }))).toBe(true);
    });

    test('returns true when payload is null (payload is required to exist, not be truthy)', () => {
        expect(isWriteBackChange(valid({ payload: null }))).toBe(true);
    });

    test('returns true when payload is an empty object', () => {
        expect(isWriteBackChange(valid({ payload: {} }))).toBe(true);
    });

    test('returns true when payload is a string', () => {
        expect(isWriteBackChange(valid({ payload: 'raw-delta' }))).toBe(true);
    });

    test('returns true when sourcePath is an empty string', () => {
        expect(isWriteBackChange(valid({ sourcePath: '' }))).toBe(true);
    });

    for (const kind of ['edit', 'comment', 'status', 'delete']) {
        test(`returns true for changeKind="${kind}"`, () => {
            expect(isWriteBackChange(valid({ changeKind: kind }))).toBe(true);
        });
    }
});

// ─── Invalid inputs ───────────────────────────────────────────────────────────

describe('isWriteBackChange — null / primitive guards', () => {
    test('returns false for null', () => {
        expect(isWriteBackChange(null)).toBe(false);
    });

    test('returns false for undefined', () => {
        expect(isWriteBackChange(undefined)).toBe(false);
    });

    test('returns false for a plain string', () => {
        expect(isWriteBackChange('edit')).toBe(false);
    });

    test('returns false for a number', () => {
        expect(isWriteBackChange(42)).toBe(false);
    });

    test('returns false for an empty object', () => {
        expect(isWriteBackChange({})).toBe(false);
    });
});

describe('isWriteBackChange — required field failures', () => {
    test('returns false when documentId is missing', () => {
        const { documentId: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false when documentId is an empty string', () => {
        expect(isWriteBackChange(valid({ documentId: '' }))).toBe(false);
    });

    test('returns false when documentId is a number', () => {
        expect(isWriteBackChange(valid({ documentId: 123 }))).toBe(false);
    });

    test('returns false when sourceId is missing', () => {
        const { sourceId: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false when sourceId is an empty string', () => {
        expect(isWriteBackChange(valid({ sourceId: '' }))).toBe(false);
    });

    test('returns false when sourcePath is missing', () => {
        const { sourcePath: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false when sourcePath is not a string', () => {
        expect(isWriteBackChange(valid({ sourcePath: 123 }))).toBe(false);
    });

    test('returns false when changeKind is missing', () => {
        const { changeKind: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false for an unknown changeKind', () => {
        expect(isWriteBackChange(valid({ changeKind: 'upsert' }))).toBe(false);
    });

    test('returns false when payload key is entirely absent', () => {
        const { payload: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false when baseRevision is a number (not string or null)', () => {
        expect(isWriteBackChange(valid({ baseRevision: 123 }))).toBe(false);
    });

    test('returns false when at is missing', () => {
        const { at: _, ...rest } = valid();
        expect(isWriteBackChange(rest)).toBe(false);
    });

    test('returns false when at is not a string', () => {
        expect(isWriteBackChange(valid({ at: Date.now() }))).toBe(false);
    });
});

// ─── VALID_CHANGE_KINDS ───────────────────────────────────────────────────────

describe('VALID_CHANGE_KINDS', () => {
    test('contains exactly edit, comment, status, delete', () => {
        expect([...VALID_CHANGE_KINDS].sort()).toEqual(['comment', 'delete', 'edit', 'status']);
    });

    test('is frozen', () => {
        expect(Object.isFrozen(VALID_CHANGE_KINDS)).toBe(true);
    });
});
