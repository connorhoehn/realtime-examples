// test/gateway-event-declarations.test.js
//
// Coverage for the Phase 56 gateway event declarations file.
// Verifies:
//   1. Every declaration conforms to the event-catalog EventDeclaration shape.
//   2. Every declaration's schema validates the frame's `type` discriminator.
//   3. No declarations are duplicated by name.
//   4. The set covers every frame type the gateway actually emits today
//      (anchored by the validator's allowedServices whitelist + the
//      well-known suffix families).

'use strict';

const {
    GATEWAY_EVENT_DECLARATIONS,
    PRODUCER,
    declareGatewayEvents,
} = require('../src/observability/gateway-event-declarations');

describe('gateway-event-declarations', () => {
    test('every declaration has the EventDeclaration required fields', () => {
        for (const decl of GATEWAY_EVENT_DECLARATIONS) {
            expect(typeof decl.name).toBe('string');
            expect(decl.name.length).toBeGreaterThan(0);
            expect(decl.schema).toBeDefined();
            expect(typeof decl.schema).toBe('object');
            expect(decl.transport).toBe('signal');
            expect(decl.producer).toBe(PRODUCER);
        }
    });

    test('declarations have unique names', () => {
        const names = GATEWAY_EVENT_DECLARATIONS.map((d) => d.name);
        expect(new Set(names).size).toBe(names.length);
    });

    test('every schema requires a top-level "type" property', () => {
        for (const decl of GATEWAY_EVENT_DECLARATIONS) {
            expect(decl.schema.required).toContain('type');
            expect(decl.schema.properties).toBeDefined();
            expect(decl.schema.properties.type).toBeDefined();
        }
    });

    test('every schema pins type discriminator to declaration name', () => {
        for (const decl of GATEWAY_EVENT_DECLARATIONS) {
            // `{ const: 'name' }` is what baseFrameSchema produces.
            expect(decl.schema.properties.type.const).toBe(decl.name);
        }
    });

    test('covers all validator-whitelisted services as top-level frames', () => {
        const allowed = [
            'chat', 'presence', 'cursor', 'reaction', 'social',
            'activity', 'crdt', 'document-events', 'pipeline', 'call',
        ];
        const declaredNames = new Set(GATEWAY_EVENT_DECLARATIONS.map((d) => d.name));
        for (const svc of allowed) {
            expect(declaredNames.has(svc)).toBe(true);
        }
    });

    test('covers known suffix families', () => {
        const names = new Set(GATEWAY_EVENT_DECLARATIONS.map((d) => d.name));
        const expected = [
            'crdt:update', 'crdt:snapshot', 'crdt:awareness', 'crdt:doc-replaced',
            'activity:event',
            'pipeline:event', 'pipeline:snapshot', 'pipeline:history', 'pipeline:ack',
            'ingest:event',
            'documents:presence',
            'error',
        ];
        for (const name of expected) {
            expect(names.has(name)).toBe(true);
        }
    });

    test('declareGatewayEvents forwards each declaration to catalog.declare', async () => {
        const calls = [];
        const fakeCatalog = {
            declare: async (decl) => { calls.push(decl); },
        };
        await declareGatewayEvents(fakeCatalog);
        expect(calls).toHaveLength(GATEWAY_EVENT_DECLARATIONS.length);
        expect(calls[0]).toBe(GATEWAY_EVENT_DECLARATIONS[0]);
    });
});
