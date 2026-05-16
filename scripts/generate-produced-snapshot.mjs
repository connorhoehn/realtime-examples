#!/usr/bin/env node
// scripts/generate-produced-snapshot.mjs
//
// Generates contracts/produced.snapshot.json from the gateway event
// declarations (src/observability/gateway-event-declarations.ts).
//
// Usage:
//   node scripts/generate-produced-snapshot.mjs
//
// The snapshot captures every event the gateway declares itself as
// producer of, along with a schema fingerprint. Commit the result and
// use scripts/contract-test.sh (or the Jest test) to detect drift.

import { createRequire } from 'module';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

// Register ts-node in CommonJS mode (matches tsconfig.server.json).
const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = resolve(repoRoot, 'tsconfig.server.json');
require('ts-node/register');

const { GATEWAY_EVENT_DECLARATIONS, PRODUCER } =
  require('../src/observability/gateway-event-declarations');
const { computeSchemaFingerprint } = require('@connorhoehn/event-catalog');

const ecPkgPath = resolve(repoRoot, 'node_modules/@connorhoehn/event-catalog/package.json');
const ecVersion = JSON.parse(readFileSync(ecPkgPath, 'utf8')).version;

const produced = GATEWAY_EVENT_DECLARATIONS
  .map(decl => ({
    name:              decl.name,
    transport:         decl.transport,
    namespace:         decl.namespace ?? null,
    producer:          Array.isArray(decl.producer) ? decl.producer : [decl.producer],
    schemaFingerprint: decl.schema ? computeSchemaFingerprint(decl.schema) : null,
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

const snapshot = {
  _meta: {
    producer:              PRODUCER,
    eventCatalogVersion:   ecVersion,
    count:                 produced.length,
  },
  produced,
};

const outPath = resolve(repoRoot, 'contracts/produced.snapshot.json');
mkdirSync(resolve(repoRoot, 'contracts'), { recursive: true });
writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n');
console.log(`✓ wrote contracts/produced.snapshot.json (${produced.length} produced events)`);
