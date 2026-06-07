// test/server-boot-presence-registry-wireup.test.js
//
// Boot-path regression net for the W2.3 / audit #9 PresenceRegistry
// shadow-write wiring in `src/server.ts`. Complements the existing
// unit coverage on the PresenceService side (the `setPresenceRegistry`
// setter behaviour + the `WSG_PRESENCE_REGISTRY_AUTHORITATIVE` read
// path at `src/realtime-fanout/presence-service.ts:230`): those unit
// tests construct PresenceService with a registry directly and assert
// the consumer contract. This test asserts that `src/server.ts` itself
// still SCHEDULES the late-attach hook AND threads the bootstrap-time
// `presenceRegistry` into the live `PresenceService` via
// `setPresenceRegistry(...)` at boot.
//
// W2.3 / audit #9 / commit `6875f93` history:
//   Before this wire-up landed, presence reads were per-replica:
//   a user joining on Node B was invisible to roster reads served on
//   Node A. W2.3 flipped `WSG_PRESENCE_REGISTRY_AUTHORITATIVE` default
//   to ON (`src/realtime-fanout/presence-service.ts:232`) AND the
//   cluster-bootstrap path constructs a CRDT `EntityRegistry` once
//   (`src/cluster/cluster-bootstrap.ts:351-364`) which the gateway
//   then attaches to the PresenceService via the late-attach hook at
//   `src/server.ts:447` → `src/server.ts:2688-2722`. Without the
//   literal `_attachPresenceRegistryWhenReady` schedule + the literal
//   `setPresenceRegistry(registry)` call inside it, the bootstrap-time
//   registry is constructed but never injected, every replica silently
//   falls back to in-memory-only presence, and the cross-node roster
//   story regresses. The existing PresenceService unit tests stay
//   green because they wire the registry directly.
//
//   The sentinels below directly assert the literal bind sites at
//   server.ts:447 (schedule) and server.ts:2688-2722 (hook body). If
//   the wiring is refactored intentionally (e.g. moved into a service
//   container's lifecycle hook, extracted to a helper, etc.), update
//   the regex sentinels to match the new shape.
//
// Parallel shape to:
//   - test/server-boot-call-state-store-wireup.test.js (hub#1465, W2.1)
//   - test/server-boot-room-state-store-wireup.test.js (hub#1468, audit #8)
//   - test/server-boot-sweeper-leader-wireup.test.js (hub#1414, W2.4)
//   - test/server-boot-ownership-gated-wireup.test.js (hub#1390, W2.2/9/10)
//   - test/server-boot-cluster-size-wireup.test.js (hub#1463, audit #15)
// All six cover the constitution's "Multi-node Operational Surface
// (post-W2)" boot-time bindings.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

// Slice a fixed window starting from a needle so each assertion stays
// inside its own block (regex can't match balanced braces).
function sliceFromNeedle(needle, size) {
    const idx = SERVER_SRC.indexOf(needle);
    expect(idx).toBeGreaterThan(0);
    return SERVER_SRC.slice(idx, idx + (size || 2000));
}

describe('boot-path wire-up: src/server.ts schedules _attachPresenceRegistryWhenReady and threads registry into PresenceService.setPresenceRegistry (W2.3 / audit #9 / `6875f93` regression net)', () => {
    test('Server class declares `_attachPresenceRegistryWhenReady(): void` method', () => {
        // The method declaration is the load-bearing entry point. A
        // refactor that renames it (e.g. `_attachPresenceShadowWrite`)
        // without updating the schedule call site below would still
        // type-check but silently sever the wire.
        expect(SERVER_SRC).toMatch(
            /_attachPresenceRegistryWhenReady\s*\(\s*\)\s*:\s*void\s*\{/
        );
    });

    test('initialize() schedules `this._attachPresenceRegistryWhenReady()` immediately AFTER `this._attachPeerMessagingWhenReady()`', () => {
        // The pair-call ordering is the canonical post-W2 pattern:
        // peer-messaging attach precedes presence-registry attach (both
        // depend on the same room-ownership-service singleton + Redis
        // client). A refactor that moves the presence-registry attach
        // BEFORE peer-messaging would still execute (both are async)
        // but inverts the documented post-W2 ordering invariant; a
        // refactor that drops the presence-registry attach entirely
        // would lose the wire silently.
        expect(SERVER_SRC).toMatch(
            /this\._attachPeerMessagingWhenReady\s*\(\s*\)\s*;\s*\n\s*this\._attachPresenceRegistryWhenReady\s*\(\s*\)\s*;/
        );
    });

    test('hook body sources the registry via `getRoomOwnershipService({ logger, bootstrapOptions: { redisClient: this.redisPublisher } })` — not a fresh EntityRegistryFactory.create here', () => {
        // The bootstrap-time CRDT registry lives ON the room-ownership-
        // service singleton (constructed at cluster-bootstrap.ts:351).
        // The hook MUST consult that singleton — a refactor that calls
        // `EntityRegistryFactory.create(...)` inline here would
        // construct a SECOND registry that partitions shadow-writes
        // from the bootstrap-time one, breaking authoritative reads.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        expect(block).toMatch(
            /getRoomOwnershipService\s*\(\s*\{[\s\S]{0,200}?logger\s*:\s*this\.logger\s*,[\s\S]{0,200}?bootstrapOptions\s*:\s*\{[\s\S]{0,80}?redisClient\s*:\s*this\.redisPublisher[\s\S]{0,40}?\}[\s\S]{0,40}?\}\s*\)/
        );
        // Guard against the partitioning regression — no inline
        // EntityRegistryFactory.create(...) call inside the hook body.
        expect(block.slice(0, block.indexOf('.catch('))).not.toMatch(
            /EntityRegistryFactory\.create\s*\(/
        );
    });

    test('hook reads the registry off `svc.presenceRegistry` (the bootstrap-time singleton field)', () => {
        // The singleton exposes its CRDT registry via a documented
        // public field. A refactor that reaches into a different field
        // (`svc._registry`, `svc.entityRegistry`, etc.) would resolve
        // to undefined and trip the null-short-circuit silently.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        expect(block).toMatch(
            /svc\s*&&\s*svc\.presenceRegistry\s*\?\s*svc\.presenceRegistry\s*:\s*null/
        );
    });

    test('null-registry short-circuits with a debug log naming "Presence shadow-write registry unavailable"', () => {
        // The null arm is what keeps dev (no Redis) + flag-off boots
        // silent instead of warning. The operator-facing text is the
        // sentinel — a refactor that drops the log makes the absence
        // of the wire invisible during triage.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        expect(block).toMatch(
            /if\s*\(\s*!\s*registry\s*\)\s*\{[\s\S]{0,300}?Presence\s+shadow-write\s+registry\s+unavailable/
        );
    });

    test('hook looks up the presence service via `this.services.get(\'presence\')` (registration model, not a private field)', () => {
        // The PresenceService lives in the gateway's named-service
        // container. A refactor that switches to `this._presenceService`
        // would silently miss test-mode injections + break the standard
        // service lookup contract used by the rest of the boot path.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        expect(block).toMatch(
            /this\.services\s*&&\s*this\.services\.get\s*\?\s*this\.services\.get\s*\(\s*['"]presence['"]\s*\)\s*:\s*null/
        );
    });

    test('missing-presenceService short-circuit log mentions `setPresenceRegistry` so the cause is greppable', () => {
        // When the PresenceService is absent or the setter signature
        // drifted, the hook MUST name the missing method so an on-call
        // triaging "presence not attached" can find the regression.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        expect(block).toMatch(
            /if\s*\(\s*!\s*presenceService[\s\S]{0,200}?setPresenceRegistry[\s\S]{0,400}?return\s*;/
        );
    });

    test('happy path calls `presenceService.setPresenceRegistry(registry)` followed by an info log "Presence shadow-write registry attached"', () => {
        // The literal injection point + the success log are what an
        // on-call greps for ("registry attached") to confirm the wire
        // ran at boot. A refactor that drops either is the regression
        // class this whole file is here to catch.
        const block = sliceFromNeedle('_attachPresenceRegistryWhenReady(): void {', 1500);
        // Match must be at line start (after indentation only) — guards
        // against the regression where the call is commented out but
        // the textual `presenceService.setPresenceRegistry(registry);`
        // still appears as `// presenceService.setPresenceRegistry(...)`
        // and the bare-string regex would still trip green.
        expect(block).toMatch(
            /^[ \t]+presenceService\.setPresenceRegistry\s*\(\s*registry\s*\)\s*;/m
        );
        expect(block).toMatch(
            /^[ \t]+this\.logger\.info\s*\(\s*[`'"][^`'"]*Presence\s+shadow-write\s+registry\s+attached/m
        );
    });

    test('there is exactly ONE `_attachPresenceRegistryWhenReady()` schedule call in src/server.ts (no accidental double-attach)', () => {
        // Catches a refactor that copy-pastes the schedule (e.g. one
        // in initialize() and a second in a "restart" path) which
        // would attach the registry twice and either double-log the
        // success or race two setter calls on the PresenceService.
        const matches = SERVER_SRC.match(/this\._attachPresenceRegistryWhenReady\s*\(\s*\)/g);
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(1);
    });

    test('there is exactly ONE `_attachPresenceRegistryWhenReady(): void {` method declaration (no shadowed copy)', () => {
        // Defensive: a refactor that adds a second declaration (e.g.
        // in a subclass or via a copy-paste) would silently shadow the
        // canonical one. The pair-check (this + the schedule-count
        // sentinel above) locks the wire shape to a single owner.
        const matches = SERVER_SRC.match(/_attachPresenceRegistryWhenReady\s*\(\s*\)\s*:\s*void\s*\{/g);
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(1);
    });
});
