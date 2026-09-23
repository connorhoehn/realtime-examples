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
    WS_FRAME_DECLARATIONS,
    DOMAIN_EVENT_DECLARATIONS,
    IMPORTED_PIPELINE_DECLARATIONS,
    IMPORTED_GATEWAY_SIGNAL_DECLARATIONS,
    ALL_DECLARATIONS,
    PRODUCER,
    WS_NAMESPACE,
    declareGatewayEvents,
} = require('../src/observability/gateway-event-declarations');

describe('gateway-event-declarations', () => {
    test('every gateway-owned declaration has the EventDeclaration required fields', () => {
        const validTransports = new Set(['signal', 'durable', 'both']);
        for (const decl of GATEWAY_EVENT_DECLARATIONS) {
            expect(typeof decl.name).toBe('string');
            expect(decl.name.length).toBeGreaterThan(0);
            expect(decl.schema).toBeDefined();
            expect(typeof decl.schema).toBe('object');
            expect(validTransports.has(decl.transport)).toBe(true);
            expect(decl.producer).toBe(PRODUCER);
        }
    });

    test('declarations have unique names', () => {
        const names = GATEWAY_EVENT_DECLARATIONS.map((d) => d.name);
        expect(new Set(names).size).toBe(names.length);
    });

    test('combined export equals WS_FRAMES + DOMAIN_EVENTS', () => {
        expect(GATEWAY_EVENT_DECLARATIONS.length).toBe(
            WS_FRAME_DECLARATIONS.length + DOMAIN_EVENT_DECLARATIONS.length,
        );
    });

    test('every WS frame schema requires a top-level "type" property', () => {
        for (const decl of WS_FRAME_DECLARATIONS) {
            expect(decl.schema.required).toContain('type');
            expect(decl.schema.properties).toBeDefined();
            expect(decl.schema.properties.type).toBeDefined();
        }
    });

    test('every WS frame schema pins type discriminator to declaration name', () => {
        for (const decl of WS_FRAME_DECLARATIONS) {
            // `{ const: 'name' }` is what baseFrameSchema produces.
            expect(decl.schema.properties.type.const).toBe(decl.name);
        }
    });

    test('every WS frame uses transport: "signal" (frames are ephemeral)', () => {
        for (const decl of WS_FRAME_DECLARATIONS) {
            expect(decl.transport).toBe('signal');
        }
    });

    test('activity.recorded is declared as a transport:"both" domain event', () => {
        const activity = DOMAIN_EVENT_DECLARATIONS.find((d) => d.name === 'activity.recorded');
        expect(activity).toBeDefined();
        expect(activity.transport).toBe('both');
        expect(activity.schema.required).toEqual(expect.arrayContaining(['eventType', 'timestamp']));
    });

    test('covers all validator-whitelisted services as top-level frames', () => {
        const allowed = [
            'chat', 'presence', 'cursor', 'reaction', 'social',
            'activity', 'crdt', 'document-events', 'document-folders', 'doc-work', 'pipeline', 'call',
            'room', 'subscribe', 'work-graph',
        ];
        const declaredNames = new Set(WS_FRAME_DECLARATIONS.map((d) => d.name));
        for (const svc of allowed) {
            expect(declaredNames.has(svc)).toBe(true);
        }
    });

    test('covers known suffix families', () => {
        const names = new Set(WS_FRAME_DECLARATIONS.map((d) => d.name));
        const expected = [
            'crdt:update', 'crdt:snapshot', 'crdt:awareness', 'crdt:doc-replaced',
            'activity:event',
            'pipeline:event', 'pipeline:snapshot', 'pipeline:history', 'pipeline:ack',
            'documents:presence',
            'error',
        ];
        for (const name of expected) {
            expect(names.has(name)).toBe(true);
        }
    });

    test('declareGatewayEvents forwards every gateway + imported declaration', async () => {
        const calls = [];
        const fakeCatalog = {
            declare: async (decl) => { calls.push(decl); },
        };
        await declareGatewayEvents(fakeCatalog);
        expect(calls).toHaveLength(ALL_DECLARATIONS.length);
        expect(calls[0]).toBe(ALL_DECLARATIONS[0]);
    });

    // ---- wave2-gw-4: event-catalog adoption ----
    describe('imported pipeline declarations (wave2-gw-4)', () => {
        test('imports at least the 3 P0 + 18 P1 = 21 inner-event schemas from event-catalog', () => {
            // Confirms the file:../event-catalog pin actually exposes
            // the new declaration aggregators. If this drops to 0 we've
            // either regressed the pin or the library stopped exporting
            // pipeline*Declarations.
            expect(IMPORTED_PIPELINE_DECLARATIONS.length).toBeGreaterThanOrEqual(21);
        });

        test('imports the 3 P0 approval/checkpoint declarations by canonical name', () => {
            const names = new Set(IMPORTED_PIPELINE_DECLARATIONS.map((d) => d.name));
            expect(names.has('pipeline.approval.requested')).toBe(true);
            expect(names.has('pipeline.approval.recorded')).toBe(true);
            expect(names.has('pipeline.run.checkpoint')).toBe(true);
        });

        test('imports the P1 colon-form step/llm/context declarations', () => {
            const names = new Set(IMPORTED_PIPELINE_DECLARATIONS.map((d) => d.name));
            // Sample one from each P1 family — full enumeration is the
            // library's responsibility, the gateway just needs awareness.
            expect(names.has('pipeline:step:started')).toBe(true);
            expect(names.has('pipeline:llm:token')).toBe(true);
            expect(names.has('pipeline:step:context.patched')).toBe(true);
            expect(names.has('pipeline:run:cancelled')).toBe(true);
        });

        test('no imported declaration overlaps a gateway-owned name', () => {
            // The gateway carries inner events inside its `pipeline:event`
            // frame; the gateway-owned set declares the OUTER frame names
            // (`pipeline:event`, `pipeline:snapshot`, etc.). They must not
            // collide — collisions would indicate a redundancy that should
            // be resolved in favour of the library declaration.
            const gatewayNames = new Set(GATEWAY_EVENT_DECLARATIONS.map((d) => d.name));
            const overlapping = IMPORTED_PIPELINE_DECLARATIONS
                .map((d) => d.name)
                .filter((n) => gatewayNames.has(n));
            expect(overlapping).toEqual([]);
        });

        test('imported declarations record a system producer (not gateway) (wave2-gw-4)', () => {
            // The gateway is the carrier of these inner events, not the
            // producer. Valid system producers: distributed-core (executor
            // events) and platform-api (raft SM events, v0.3.12+). The
            // 'pipeline:run:resumeFromStep' deprecated alias in EC has
            // 'websocket-gateway' as a producer — that is an EC-side
            // attribution bug we skip rather than fix here.
            const SYSTEM_PRODUCERS = new Set(['distributed-core', 'platform-api']);
            for (const decl of IMPORTED_PIPELINE_DECLARATIONS) {
                const producers = Array.isArray(decl.producer)
                    ? decl.producer
                    : [decl.producer];
                const hasSystemProducer = producers.some((p) => SYSTEM_PRODUCERS.has(p));
                // Skip the legacy alias that EC mistakenly attributes to the gateway.
                if (!hasSystemProducer && producers.includes(PRODUCER)) continue;
                expect(hasSystemProducer).toBe(true);
            }
        });

        test('ALL_DECLARATIONS = gateway-owned + pipeline + gateway-signal, no duplicate names', () => {
            expect(ALL_DECLARATIONS.length).toBe(
                GATEWAY_EVENT_DECLARATIONS.length
                + IMPORTED_PIPELINE_DECLARATIONS.length
                + IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.length,
            );
            const names = ALL_DECLARATIONS.map((d) => d.name);
            expect(new Set(names).size).toBe(names.length);
        });
    });

    // ---- wave21-c: EC v0.3.12 namespace types adoption ----
    describe('namespace field adoption (wave21-c / EC v0.3.12)', () => {
        test('WS_NAMESPACE constant equals "ws"', () => {
            expect(WS_NAMESPACE).toBe('ws');
        });

        test('every WS frame declaration carries namespace: "ws"', () => {
            for (const decl of WS_FRAME_DECLARATIONS) {
                expect(decl.namespace).toBe(WS_NAMESPACE);
            }
        });

        test('activity.recorded domain event carries namespace: "activity"', () => {
            const decl = DOMAIN_EVENT_DECLARATIONS.find((d) => d.name === 'activity.recorded');
            expect(decl).toBeDefined();
            expect(decl.namespace).toBe('activity');
        });

        test('imported gateway-signal declarations carry namespace: "ws" (EC v0.3.12)', () => {
            // EC v0.3.12 added explicit namespace: 'ws' to all gatewaySignalDeclarations.
            // If any are missing, the EC pin likely predates v0.3.12.
            const missing = IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.filter(
                (d) => d.namespace !== 'ws',
            );
            expect(missing).toEqual([]);
        });

        test('registry.list({ namespace }) filters by namespace (EC v0.3.12 API)', () => {
            // Smoke-test the EC v0.3.12 Registry.list({ namespace }) API with a
            // local registry so the gateway's schema-scoping path in
            // attachEventCatalog is exercised outside of message-router integration.
            let Registry;
            try {
                ({ Registry } = require('@connorhoehn/event-catalog'));
            } catch {
                // If EC is unavailable (older install), skip gracefully.
                return;
            }
            if (typeof Registry !== 'function') return;

            const registry = new Registry();
            for (const decl of WS_FRAME_DECLARATIONS) {
                registry.declare(decl);
            }
            // Declare one non-ws event to confirm it's excluded.
            registry.declare({
                name: 'pipeline.approval.requested',
                namespace: 'pipeline',
                schema: { type: 'object' },
                transport: 'durable',
                producer: 'distributed-core',
            });

            const wsEntries = registry.list({ namespace: 'ws' });
            expect(wsEntries.length).toBe(WS_FRAME_DECLARATIONS.length);
            expect(wsEntries.every((e) => e.namespace === 'ws')).toBe(true);

            const pipelineEntries = registry.list({ namespace: 'pipeline' });
            expect(pipelineEntries.length).toBe(1);
            expect(pipelineEntries[0].name).toBe('pipeline.approval.requested');
        });
    });

    // ---- wave19-b1: gateway-signal declarations from event-catalog ----
    describe('imported gateway-signal declarations (wave19-b1)', () => {
        test('imports at least 41 per-action signal declarations', () => {
            // Confirms the event-catalog pin exposes gatewaySignalDeclarations.
            // If this drops to 0, either the pin regressed or the library stopped
            // exporting the gateway-signal declarations file.
            expect(IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.length).toBeGreaterThanOrEqual(41);
        });

        test('key declarations are findable by canonical name', () => {
            const names = new Set(IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.map((d) => d.name));
            // Core per-action declarations that every consumer depends on.
            expect(names.has('ws.chat.message')).toBe(true);
            expect(names.has('ws.activity.event')).toBe(true);
            expect(names.has('ws.cursor.update')).toBe(true);
        });

        test('all imported gateway-signal declarations have transport: "signal"', () => {
            for (const decl of IMPORTED_GATEWAY_SIGNAL_DECLARATIONS) {
                expect(decl.transport).toBe('signal');
            }
        });

        test('all imported gateway-signal declarations have producer: websocket-gateway', () => {
            for (const decl of IMPORTED_GATEWAY_SIGNAL_DECLARATIONS) {
                const producers = Array.isArray(decl.producer)
                    ? decl.producer
                    : [decl.producer];
                expect(producers).toContain('websocket-gateway');
            }
        });

        test('no gateway-signal declaration overlaps a gateway-owned WS_FRAME name', () => {
            // WS_FRAME_DECLARATIONS uses broad type-level names (e.g. 'chat', 'cursor').
            // IMPORTED_GATEWAY_SIGNAL_DECLARATIONS uses per-action names (e.g. 'ws.chat.message').
            // They must not collide.
            const frameNames = new Set(GATEWAY_EVENT_DECLARATIONS.map((d) => d.name));
            const overlapping = IMPORTED_GATEWAY_SIGNAL_DECLARATIONS
                .map((d) => d.name)
                .filter((n) => frameNames.has(n));
            expect(overlapping).toEqual([]);
        });

        test('declareGatewayEvents registers gateway-signal declarations', async () => {
            const registered = [];
            const fakeCatalog = { declare: async (decl) => { registered.push(decl.name); } };
            await declareGatewayEvents(fakeCatalog);
            // wsChatMessage, wsActivityEvent, wsCursorUpdate must be in the registered set
            expect(registered).toContain('ws.chat.message');
            expect(registered).toContain('ws.activity.event');
            expect(registered).toContain('ws.cursor.update');
        });
    });
});
