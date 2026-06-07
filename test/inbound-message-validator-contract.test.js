// test/inbound-message-validator-contract.test.js
//
// Contract tests for src/observability/inbound-message-validator.ts.
//
// The happy paths (warn/enforce/off for known + unknown types) are covered in
// test/inbound-message-validator.test.js. This file pins the operator-facing
// env-var parsing contract and the client-edge messageType edge cases that
// the wireup at src/core/message-router.ts:1801-1802 depends on.
//
// Why each section matters:
//
//   1. resolveInboundValidationMode env-var parsing.
//      Operators set EVENT_CATALOG_INBOUND_VALIDATION at boot. A refactor
//      that drops .trim() or .toLowerCase() would silently downgrade
//      `=  ENFORCE  ` to warn — letting unknown WS types through in prod
//      when the operator believed enforce was on. The '0' sentinel and the
//      empty-string default are also operator-facing knobs.
//
//   2. createInboundMessageValidator messageType edge cases.
//      The predicate is called per inbound WS frame. A malformed `service`
//      field (empty string, non-string from a bad client) must skip this
//      validator early so other validators (the structural parser) reject
//      it with a clearer error. A future refactor that tightens this
//      check to "any non-known string returns false in enforce" would
//      regress the contract — empty/non-string should ALWAYS fall through
//      regardless of mode.

'use strict';

const {
    createInboundMessageValidator,
    resolveInboundValidationMode,
} = require('../src/observability/inbound-message-validator');

// ---------------------------------------------------------------------------
// 1. resolveInboundValidationMode — env-var parsing contract
// ---------------------------------------------------------------------------

describe('resolveInboundValidationMode — empty / whitespace input', () => {
    test('empty string returns warn (falsy raw branch)', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '' })).toBe('warn');
    });

    test('whitespace-only input returns warn (trim → empty → no match)', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '   ' })).toBe('warn');
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '\t\n' })).toBe('warn');
    });

    test('undefined (env key absent) returns warn', () => {
        const env = {};
        expect(resolveInboundValidationMode(env)).toBe('warn');
    });
});

describe('resolveInboundValidationMode — case-insensitivity contract', () => {
    test('uppercase OFF returns off', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'OFF' })).toBe('off');
    });

    test('uppercase ENFORCE returns enforce', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'ENFORCE' })).toBe('enforce');
    });

    test('uppercase STRICT (alias) returns enforce', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'STRICT' })).toBe('enforce');
    });

    test('uppercase FALSE returns off', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'FALSE' })).toBe('off');
    });

    test('mixed case Off returns off', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'Off' })).toBe('off');
    });

    test('mixed case Enforce returns enforce', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'Enforce' })).toBe('enforce');
    });
});

describe('resolveInboundValidationMode — sentinel and whitespace-padding contract', () => {
    test("'0' sentinel returns off", () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '0' })).toBe('off');
    });

    test('surrounding whitespace around enforce is trimmed', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '  enforce  ' })).toBe('enforce');
    });

    test('surrounding whitespace around off is trimmed', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '\toff\n' })).toBe('off');
    });

    test('whitespace + uppercase combined still resolves correctly', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: '  ENFORCE  ' })).toBe('enforce');
    });
});

describe('resolveInboundValidationMode — default env source', () => {
    test('with no arg, reads process.env (returns warn when key absent)', () => {
        const prev = process.env.EVENT_CATALOG_INBOUND_VALIDATION;
        delete process.env.EVENT_CATALOG_INBOUND_VALIDATION;
        try {
            expect(resolveInboundValidationMode()).toBe('warn');
        } finally {
            if (prev !== undefined) process.env.EVENT_CATALOG_INBOUND_VALIDATION = prev;
        }
    });

    test('with no arg, reads process.env (resolves enforce when set)', () => {
        const prev = process.env.EVENT_CATALOG_INBOUND_VALIDATION;
        process.env.EVENT_CATALOG_INBOUND_VALIDATION = 'enforce';
        try {
            expect(resolveInboundValidationMode()).toBe('enforce');
        } finally {
            if (prev === undefined) delete process.env.EVENT_CATALOG_INBOUND_VALIDATION;
            else process.env.EVENT_CATALOG_INBOUND_VALIDATION = prev;
        }
    });
});

// ---------------------------------------------------------------------------
// 2. createInboundMessageValidator — messageType edge cases
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — empty / non-string messageType', () => {
    let warnSpy;

    beforeEach(() => {
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    test('empty string messageType returns true in warn mode (lets other validators handle)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'warn');
        expect(validate('')).toBe(true);
    });

    test('empty string messageType returns true in enforce mode (lets other validators handle)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate('')).toBe(true);
    });

    test('empty string messageType does not log a console.warn in warn mode', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'warn');
        validate('');
        expect(warnSpy).not.toHaveBeenCalled();
    });

    test('null messageType returns true (non-string short-circuit)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate(null)).toBe(true);
    });

    test('undefined messageType returns true (non-string short-circuit)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate(undefined)).toBe(true);
    });

    test('numeric messageType returns true (non-string short-circuit)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate(42)).toBe(true);
    });

    test('object messageType returns true (non-string short-circuit)', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate({ foo: 'bar' })).toBe(true);
    });

    test('non-string messageType does not log a console.warn in warn mode', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'warn');
        validate(null);
        validate(undefined);
        validate(42);
        expect(warnSpy).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// 3. createInboundMessageValidator — console.warn quietness contract
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — modes that must NOT log', () => {
    let warnSpy;

    beforeEach(() => {
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    test('enforce mode: unknown type returns false WITHOUT logging', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'enforce');
        expect(validate('unknown-service')).toBe(false);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    test('off mode: unknown type returns true WITHOUT logging', () => {
        const validate = createInboundMessageValidator(new Set(['chat']), 'off');
        expect(validate('anything')).toBe(true);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    test('null knownTypes: any type returns true WITHOUT logging (no catalog snapshot)', () => {
        const validate = createInboundMessageValidator(null, 'warn');
        expect(validate('chat')).toBe(true);
        expect(validate('unknown-service')).toBe(true);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    test('off mode + null knownTypes returns true WITHOUT logging', () => {
        const validate = createInboundMessageValidator(null, 'off');
        expect(validate('anything')).toBe(true);
        expect(warnSpy).not.toHaveBeenCalled();
    });
});
