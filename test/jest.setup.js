// test/jest.setup.js
//
// Gateway-wide jest hooks. Loaded via `setupFiles` in jest.config.js so it
// runs once per worker BEFORE the test framework wires up its own globals
// — early enough that the DC-side test-env detection
// (`IS_TEST_ENV = process.env.NODE_ENV === 'test' || JEST_WORKER_ID set`)
// already sees the right values when distributed-core's modules import.
//
// What we set here:
//   - NODE_ENV=test if jest didn't already set it (it usually does, but
//     `jest --env=node` paths don't always force the env). DC's
//     FrameworkLogger and CircuitBreaker / RetryManager / transport adapters
//     read this at module-load time to decide whether to emit logs.
//   - WSG_TEST_FAST_MODE / PIPELINE_TEST_FAST_MODE default-on (they're
//     opt-out in src/cluster/cluster-bootstrap.js and
//     social-api/src/pipeline/bootstrap.ts respectively). Setting them
//     explicitly here documents the intent and lets a one-off run override
//     by passing `WSG_TEST_FAST_MODE=false jest …`.
//
// NOTE: We deliberately do NOT silence jest's own framework output (suite
// names, ✓/✗ markers, summary). Only DC-internal noise is targeted.

if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'test';
}

// Enable fast-timer + log-suppression mode unless the operator opted out
// at the shell level. The bootstraps treat unset as "on" too, but writing
// the value here makes the mode visible in process.env for any nested
// child processes (e.g. spawned workers) that inherit our environment.
if (process.env.WSG_TEST_FAST_MODE == null) {
    process.env.WSG_TEST_FAST_MODE = 'true';
}
if (process.env.PIPELINE_TEST_FAST_MODE == null) {
    process.env.PIPELINE_TEST_FAST_MODE = 'true';
}

// Point AWS SDK to DynamoDB local for integration tests
if (process.env.LOCALSTACK_ENDPOINT == null) {
    process.env.LOCALSTACK_ENDPOINT = 'http://localhost:8000';
}
if (process.env.AWS_REGION == null) {
    process.env.AWS_REGION = 'us-east-1';
}

// A stray `npm install` inside src/ creates src/node_modules, which shadows
// the root install for every src/ module: jest.mock('@aws-sdk/...') in a test
// then mocks a DIFFERENT copy than the one the code under test loads, and 17
// unrelated tests fail with "Number of calls: 0" (2026-09-23; the tree had sat
// there since 09-20). Fail loudly with the cause instead. See .gitignore.
{
    const path = require('path');
    const stray = path.join(__dirname, '..', 'src', 'node_modules');
    if (require('fs').existsSync(stray)) {
        throw new Error(`${stray} exists and shadows the root node_modules (breaks jest.mock). Remove it: rm -rf src/node_modules — src/package.json pins are for the Docker build only.`);
    }
}

// One-flag dev convention: the unit suite runs as local development unless a
// test says otherwise (tests of "shortcut ignored without the flag" delete it
// or pass an explicit env). Production-posture tests set NODE_ENV=production.
if (process.env.INSECURE_DEV_MODE === undefined) {
    process.env.INSECURE_DEV_MODE = 'true';
}
