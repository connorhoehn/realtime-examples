/** @type {import('jest').Config} */
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    rootDir: '.',
    roots: ['<rootDir>/test'],
    testMatch: ['**/*.test.ts'],
    transform: {
        '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
    },
    // Module resolution walks up to the gateway-root node_modules where the
    // shared toolchain (jest/ts-jest/typescript) + distributed-core live, so
    // this module stays self-contained without a duplicate install.
    moduleDirectories: ['node_modules', '../node_modules'],
    clearMocks: true,
};
