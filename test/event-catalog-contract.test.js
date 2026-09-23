// test/event-catalog-contract.test.js
//
// Contract snapshot test for task#68 (EC v0.3.32 consumer contract).
//
// Validates that contracts/produced.snapshot.json matches what the current
// gateway-event-declarations.ts actually declares. Catches accidental schema
// changes and name renames before they silently break downstream consumers.
//
// When a change to declarations is intentional, regenerate the snapshot:
//   node scripts/generate-produced-snapshot.mjs

'use strict';

const fs    = require('fs');
const path  = require('path');

const { GATEWAY_EVENT_DECLARATIONS, PRODUCER } =
  require('../src/observability/gateway-event-declarations');
const { computeSchemaFingerprint } = require('@connorhoehn/event-catalog');

const SNAPSHOT_PATH = path.resolve(__dirname, '../contracts/produced.snapshot.json');
const snapshot      = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));

// Build the "live" produced list from current declarations (same logic as the generator).
function buildLive() {
  return GATEWAY_EVENT_DECLARATIONS
    .map(d => ({
      name:              d.name,
      transport:         d.transport,
      namespace:         d.namespace ?? null,
      producer:          Array.isArray(d.producer) ? d.producer : [d.producer],
      schemaFingerprint: d.schema ? computeSchemaFingerprint(d.schema) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

describe('event-catalog consumer contract (task#68)', () => {
  const live = buildLive();

  test('snapshot file exists and is valid JSON', () => {
    expect(snapshot).toHaveProperty('_meta');
    expect(snapshot).toHaveProperty('produced');
    expect(Array.isArray(snapshot.produced)).toBe(true);
  });

  test('snapshot meta.producer matches gateway PRODUCER constant', () => {
    expect(snapshot._meta.producer).toBe(PRODUCER);
  });

  test('snapshot count matches actual declaration count', () => {
    expect(snapshot._meta.count).toBe(live.length);
    expect(snapshot.produced.length).toBe(live.length);
  });

  test('snapshot event names match current declarations (no additions or removals)', () => {
    const snapshotNames = new Set(snapshot.produced.map(e => e.name));
    const liveNames     = new Set(live.map(e => e.name));

    const added   = [...liveNames].filter(n => !snapshotNames.has(n));
    const removed = [...snapshotNames].filter(n => !liveNames.has(n));

    if (added.length || removed.length) {
      const msg = [
        'contracts/produced.snapshot.json is out of sync:',
        added.length   ? `  Added  (in code, not snapshot): ${added.join(', ')}`   : '',
        removed.length ? `  Removed (in snapshot, not code): ${removed.join(', ')}` : '',
        '',
        '  Regenerate: node scripts/generate-produced-snapshot.mjs',
      ].filter(Boolean).join('\n');
      throw new Error(msg);
    }
  });

  test('snapshot schema fingerprints match current declaration schemas', () => {
    const snapshotByName = Object.fromEntries(snapshot.produced.map(e => [e.name, e]));
    const drifted = [];

    for (const entry of live) {
      const committed = snapshotByName[entry.name];
      if (!committed) continue; // covered by the names test above
      if (committed.schemaFingerprint !== entry.schemaFingerprint) {
        drifted.push(entry.name);
      }
    }

    if (drifted.length) {
      throw new Error(
        `Schema fingerprint drift detected for: ${drifted.join(', ')}\n` +
        '  Regenerate: node scripts/generate-produced-snapshot.mjs',
      );
    }
  });

  test('snapshot transport + namespace match current declarations', () => {
    const snapshotByName = Object.fromEntries(snapshot.produced.map(e => [e.name, e]));
    const mismatches = [];

    for (const entry of live) {
      const committed = snapshotByName[entry.name];
      if (!committed) continue;
      if (committed.transport !== entry.transport) {
        mismatches.push(`${entry.name}: transport ${committed.transport} → ${entry.transport}`);
      }
      if ((committed.namespace ?? null) !== (entry.namespace ?? null)) {
        mismatches.push(`${entry.name}: namespace ${committed.namespace} → ${entry.namespace}`);
      }
    }

    if (mismatches.length) {
      throw new Error(
        `Transport/namespace drift:\n  ${mismatches.join('\n  ')}\n` +
        '  Regenerate: node scripts/generate-produced-snapshot.mjs',
      );
    }
  });

  test('all 31 gateway-owned event names are present in the snapshot', () => {
    // Pins the current known cardinality as a regression guard.
    // 24 → 25: call:reaction.recorded (durable in-call reaction capture).
    // 25 → 23: `ingest` and `ingest:event` went with the ingest scope removal;
    // the snapshot had been stale ever since, so this file failed on every run.
    // 23 → 26: realtime-modules' CRDTService declares crdt:persisted,
    // crdt:persistence-error and crdt:seeded (gateway-produced signals).
    // 26 → 27: document-folders (documents-folders R1).
    // 27 → 31: the doc-work, room, subscribe and work-graph WS services
    // (4197e944 declared them so the inbound validator stops warning).
    expect(snapshot.produced.length).toBe(31);
  });
});
