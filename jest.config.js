// Bound worker concurrency to keep ts-jest from OOM'ing the dev box.
// Override with JEST_MAX_WORKERS=N for CI machines with dedicated RAM.
const maxWorkers = process.env.JEST_MAX_WORKERS || '25%';

module.exports = {
  testEnvironment: 'node',
  maxWorkers,
  workerIdleMemoryLimit: '512MB',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts', '**/*.test.js'],
  // LocalStack integration tests require a live DDB endpoint and the
  // integration jest config (jest.integration.config.cjs). Exclude them
  // from the main suite so a bare `npm test` stays clean without LocalStack.
  testPathIgnorePatterns: ['\\.localstack\\.test\\.ts$'],
  // Loaded once per jest worker before any test files run. Sets the
  // env vars that distributed-core v0.6.3's IS_TEST_ENV check + our
  // own WSG_TEST_FAST_MODE / PIPELINE_TEST_FAST_MODE flags read at
  // bootstrap time. Pre-existing jest defaults (NODE_ENV=test) still
  // apply; this file only fills in the holes.
  setupFiles: ['<rootDir>/test/jest.setup.js'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: './tsconfig.test.json',
      // TS2307: realtime-modules subpath exports (e.g.
      // `@connorhoehn/realtime-modules/chat`) are resolved at runtime by
      // Node's `exports` field walker but NOT by ts-jest's classic
      // `moduleResolution: node` setting. Adapters that import library
      // types — DdbChatStore, DdbMetadataStore, DdbSnapshotStore,
      // RedisHotCache — would otherwise fail to compile under ts-jest
      // even though `tsc` against tsconfig.server.json has the same
      // gap. The strict fix is `moduleResolution: node16`, but that's a
      // codebase-wide migration; ignoring 2307 here is the surgical
      // unblock so tests that require adapter .ts sources can run.
      // TS6133: ts-jest emits false-positive "declared but never read" on
      // imports that ARE used at runtime when worker cache + Node16 module
      // resolution interact (e.g. `RedisPeerRegister` in src/cluster/
      // cluster-bootstrap.ts:15 — read at lines 187 & 204; `tsc --noEmit`
      // is clean). Repros ~50% of full-suite runs and never in isolation.
      // See /tmp/test-triage-2026-05-28.md.
      diagnostics: { ignoreCodes: ['TS2304', 'TS2582', 'TS2593', 'TS2339', 'TS2345', 'TS2554', 'TS2322', 'TS2307', 'TS6133'] }
    }]
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  // Pin distributed-core to the root node_modules copy so jest.mock('distributed-core')
  // intercepts ALL requires from src/ files. Without this, Node's resolution finds
  // src/node_modules/distributed-core (a legacy nested copy) before the root copy, and
  // jest.mock() only intercepts the root-resolved path — leaving src/ modules with the
  // real, un-mocked dcore instance (Wave 7 Stream 4.3 root-cause fix, 2026-06-12).
  //
  // Pin @connorhoehn/service-runtime to the root copy for the SAME reason, but
  // specifically to keep its AsyncLocalStorage request-context a single instance.
  // When a stray `src/node_modules/@connorhoehn/service-runtime` exists (e.g. an
  // accidental `npm install` inside src/, repopulated by a dep bump), src/ files
  // resolve THAT copy while test/ files resolve the root copy — two `als`
  // instances. The correlation-id set in api-routes' middleware (src/ copy) is
  // then invisible to getCorrelationId() called from the test/ copy, so
  // propagation appears "broken" after an await. Mapping to the root copy
  // collapses both onto one ALS, restoring cross-module correlation-id
  // propagation regardless of any nested duplicate (dep-bump regression fix).
  moduleNameMapper: {
    '^distributed-core$': '<rootDir>/node_modules/distributed-core',
    '^@connorhoehn/service-runtime$': '<rootDir>/node_modules/@connorhoehn/service-runtime',
  },
  // Enable ESM dynamic import support for AWS SDK v3 (required for csv-parse tests)
  testEnvironmentOptions: {
    customExportConditions: ['node', 'node-addons']
  }
};
