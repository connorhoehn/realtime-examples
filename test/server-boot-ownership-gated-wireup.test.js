// test/server-boot-ownership-gated-wireup.test.js
//
// Boot-path regression net for the W2.2 / W2.9 / W2.10 OwnershipGated
// adapter wirings in `src/server.ts`. Complements
// `test/ownership-gated-skip-metric-wireup.test.js`: that test constructs
// each adapter with the production `onSkip: (reason) => recordXxxSkipped(reason)`
// lambda and asserts the counter ticks. This test asserts that
// `src/server.ts` itself still binds each onSkip lambda to the matching
// recorder at the literal call site — closing the gap hub#1390's own done
// summary called out:
//
//   > "this is a composition-pattern test, not a boot-level test of
//   > server.ts itself … a refactor that touches the lambda inside
//   > server.ts specifically (without affecting either side) is still
//   > uncovered. Filing a smaller-scope follow-up would be appropriate
//   > if the operator wants the literal call-site protected."
//
// Parallel shape to `test/server-boot-sweeper-leader-wireup.test.js`
// (hub#1414) — same sentinel-on-source-shape approach for a sibling
// surface in the constitution's Multi-node Operational Surface.
//
// If you refactor the wiring intentionally (e.g. extract the onSkip
// closures into a helper), update the regex sentinels below to match
// the new shape.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

// Slice a fixed window after `new OwnershipGatedXxxStore({` so each block
// is checked in isolation (avoids cross-block bleed since regex can't
// match balanced braces). 2000 chars covers each call site comfortably
// while staying inside its own construction block.
function sliceConstructorBlock(needle) {
    const idx = SERVER_SRC.indexOf(needle);
    expect(idx).toBeGreaterThan(0);
    return SERVER_SRC.slice(idx, idx + 2000);
}

describe('boot-path wire-up: src/server.ts binds OwnershipGated{Chat,Snapshot,HotCache}Store onSkip to the matching recorder (hub#1390 follow-up; closes literal-call-site gap)', () => {
    test('imports OwnershipGatedChatStore from ./realtime-fanout/chat/adapters', () => {
        expect(SERVER_SRC).toMatch(
            /import\s*\{[^}]*\bOwnershipGatedChatStore\b[^}]*\}\s*from\s*['"]\.\/realtime-fanout\/chat\/adapters['"]/
        );
    });

    test('imports OwnershipGatedSnapshotStore + OwnershipGatedHotCache from ./realtime-fanout/crdt/adapters', () => {
        // Both come from the same source module (the CRDT adapter barrel).
        const importBlock = SERVER_SRC.match(
            /import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/realtime-fanout\/crdt\/adapters['"]/
        );
        expect(importBlock).not.toBeNull();
        expect(importBlock[0]).toMatch(/\bOwnershipGatedSnapshotStore\b/);
        expect(importBlock[0]).toMatch(/\bOwnershipGatedHotCache\b/);
    });

    test('new OwnershipGatedChatStore({...}) block binds recordChatWriteSkipped via onSkip lambda (W2.9)', () => {
        const block = sliceConstructorBlock('new OwnershipGatedChatStore({');
        expect(block).toMatch(/onSkip\s*:\s*\([^)]*\)\s*=>/);
        expect(block).toMatch(/recordChatWriteSkipped\s*\(/);
    });

    test('new OwnershipGatedSnapshotStore({...}) block binds recordCrdtSnapshotSkipped via onSkip lambda (W2.2)', () => {
        const block = sliceConstructorBlock('new OwnershipGatedSnapshotStore({');
        expect(block).toMatch(/onSkip\s*:\s*\([^)]*\)\s*=>/);
        expect(block).toMatch(/recordCrdtSnapshotSkipped\s*\(/);
    });

    test('new OwnershipGatedHotCache({...}) block binds recordCrdtHotCacheSkipped via onSkip lambda (W2.10)', () => {
        const block = sliceConstructorBlock('new OwnershipGatedHotCache({');
        expect(block).toMatch(/onSkip\s*:\s*\([^)]*\)\s*=>/);
        expect(block).toMatch(/recordCrdtHotCacheSkipped\s*\(/);
    });

    test('each onSkip lambda is typed (reason: \'not_owner\') — cardinality-bounded surface contract preserved', () => {
        // The allow-list on recordXxxSkipped permits {not_owner} only;
        // narrowing the parameter type at the call site makes the contract
        // local to the wire-up. Catches a refactor that widens the type
        // (e.g. `reason: string`) and silently invites cardinality drift.
        const matches = SERVER_SRC.match(
            /onSkip\s*:\s*\(\s*reason\s*:\s*['"]not_owner['"]\s*\)\s*=>/g
        );
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(3);
    });

    test('each onSkip recorder call is wrapped in try { ... } catch so a registry hiccup never breaks the write path', () => {
        // Catches a refactor that drops the try/catch and lets a recorder
        // throw propagate up the write path — same no-throw contract
        // documented at server.ts:614 / :829 / :859.
        for (const needle of [
            'new OwnershipGatedChatStore({',
            'new OwnershipGatedSnapshotStore({',
            'new OwnershipGatedHotCache({',
        ]) {
            const block = sliceConstructorBlock(needle);
            expect(block).toMatch(/try\s*\{[\s\S]{0,200}?record[A-Z][a-zA-Z]+Skipped\s*\([\s\S]{0,80}?\}\s*catch/);
        }
    });
});
