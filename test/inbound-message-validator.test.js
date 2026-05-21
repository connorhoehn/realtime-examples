// test/inbound-message-validator.test.js
//
// Unit tests for src/observability/inbound-message-validator.ts
//
// Covers:
//   - warn mode: unknown type logs warning and returns true (passes)
//   - warn mode: known type passes silently (no console.warn)
//   - enforce mode: unknown type returns false (blocked)
//   - off mode: always returns true regardless of type

'use strict';

const {
    createInboundMessageValidator,
    resolveInboundValidationMode,
} = require('../src/observability/inbound-message-validator');

// ---------------------------------------------------------------------------
// 1. warn mode — unknown type logs, returns true
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — warn mode (unknown type)', () => {
    let warnSpy;

    beforeEach(() => {
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    test('unknown type returns true (message passes through)', () => {
        const knownTypes = new Set(['chat', 'presence']);
        const validate = createInboundMessageValidator(knownTypes, 'warn');
        expect(validate('unknown-service')).toBe(true);
    });

    test('unknown type logs a console.warn with the type name', () => {
        const knownTypes = new Set(['chat', 'presence']);
        const validate = createInboundMessageValidator(knownTypes, 'warn');
        validate('unknown-service');
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain('unknown-service');
    });
});

// ---------------------------------------------------------------------------
// 2. warn mode — known type passes silently
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — warn mode (known type)', () => {
    let warnSpy;

    beforeEach(() => {
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    test('known type returns true', () => {
        const knownTypes = new Set(['chat', 'presence', 'cursor']);
        const validate = createInboundMessageValidator(knownTypes, 'warn');
        expect(validate('chat')).toBe(true);
        expect(validate('presence')).toBe(true);
        expect(validate('cursor')).toBe(true);
    });

    test('known type does not produce a console.warn', () => {
        const knownTypes = new Set(['chat', 'presence']);
        const validate = createInboundMessageValidator(knownTypes, 'warn');
        validate('chat');
        expect(warnSpy).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// 3. enforce mode — unknown type returns false
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — enforce mode', () => {
    test('unknown type returns false', () => {
        const knownTypes = new Set(['chat', 'presence']);
        const validate = createInboundMessageValidator(knownTypes, 'enforce');
        expect(validate('malicious-service')).toBe(false);
    });

    test('known type returns true in enforce mode', () => {
        const knownTypes = new Set(['chat', 'presence']);
        const validate = createInboundMessageValidator(knownTypes, 'enforce');
        expect(validate('chat')).toBe(true);
        expect(validate('presence')).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// 4. off mode — always returns true
// ---------------------------------------------------------------------------

describe('createInboundMessageValidator — off mode', () => {
    test('unknown type returns true when mode is off', () => {
        const knownTypes = new Set(['chat']);
        const validate = createInboundMessageValidator(knownTypes, 'off');
        expect(validate('completely-unknown-type')).toBe(true);
    });

    test('null knownTypes returns true (no catalog snapshot available)', () => {
        const validate = createInboundMessageValidator(null, 'warn');
        expect(validate('anything')).toBe(true);
    });

    test('off mode with null knownTypes also returns true', () => {
        const validate = createInboundMessageValidator(null, 'off');
        expect(validate('anything')).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// 5. resolveInboundValidationMode — env var parsing
// ---------------------------------------------------------------------------

describe('resolveInboundValidationMode', () => {
    test('defaults to warn when env var is absent', () => {
        expect(resolveInboundValidationMode({})).toBe('warn');
    });

    test('returns enforce for "enforce"', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'enforce' })).toBe('enforce');
    });

    test('returns enforce for "strict" (alias)', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'strict' })).toBe('enforce');
    });

    test('returns off for "off"', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'off' })).toBe('off');
    });

    test('returns off for "false"', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'false' })).toBe('off');
    });

    test('returns warn for unrecognized value', () => {
        expect(resolveInboundValidationMode({ EVENT_CATALOG_INBOUND_VALIDATION: 'unknown-value' })).toBe('warn');
    });
});
