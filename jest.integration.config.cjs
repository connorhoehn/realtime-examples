// jest.integration.config.cjs
//
// Runs only files matching *.localstack.test.ts — these tests require a
// real DynamoDB endpoint (LocalStack or DDB-local) and are skipped
// gracefully when LOCALSTACK_ENDPOINT is not set.
//
// Run with LocalStack:
//   LOCALSTACK_ENDPOINT=http://localhost:4566 npm run test:integration
//
// Dry-run (all tests skip cleanly):
//   npm run test:integration

'use strict';

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/*.localstack.test.ts'],
  testTimeout: 30000,
  maxWorkers: 2,
  workerIdleMemoryLimit: '512MB',
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: './tsconfig.test.json',
      // Same ignore-codes as the main jest config — realtime-modules subpath
      // exports are not resolvable by ts-jest's classic moduleResolution.
      diagnostics: {
        ignoreCodes: ['TS2304', 'TS2582', 'TS2593', 'TS2339', 'TS2345', 'TS2554', 'TS2322', 'TS2307'],
      },
    }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  testEnvironmentOptions: {
    customExportConditions: ['node', 'node-addons'],
  },
};
