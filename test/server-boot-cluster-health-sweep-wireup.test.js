// test/server-boot-cluster-health-sweep-wireup.test.js
//
// Boot-path regression net for the PR-W3.4 cluster-health-sweep wiring in
// `src/server.ts` + `src/core/node-manager.ts`. The wiring is what causes
// the `cluster_split_brain_detected_total{from}` Prometheus counter to
// actually tick in production. The chain is:
//
//   server.ts (~:2792) nodeManager.attachClusterManager(cm, expectedSize)
//   server.ts (~:2805) nodeManager.attachPeerRegister(register)
//   server.ts (~:2811) nodeManager.startClusterHealthSweep()
//        ↓
//   NodeManager.startClusterHealthSweep() constructs
//     PeriodicSweep({ intervalMs, fn, runOnStart: true, onError })
//        ↓ runOnStart fires the first tick immediately
//   _refreshClusterHealthSnapshot() — reads gossipPeers + redisPeers +
//   redisReachable, calls clusterHealth(), emits split-brain metric if
//   verdict is 'partitioned'.
//
// Pre-existing coverage gap:
//   - test/cluster/split-brain-detection.test.js drives
//     `nm._refreshClusterHealthSnapshot()` directly. It NEVER calls
//     `startClusterHealthSweep()` and never reads the boot path.
//   - No test asserts the three boot calls appear in `src/server.ts` at all,
//     nor that they appear in the right relative order. A refactor that
//     drops `startClusterHealthSweep()`, reorders it BEFORE the two
//     attaches (so the first tick sees null sources and falsely reports
//     trivially-healthy), or flips `runOnStart` to false (so the first
//     real refresh is `CLUSTER_HEALTH_REFRESH_MS` minutes late) would
//     leave on-call's split-brain dashboard dead-on-arrival at N>1 while
//     every unit test stays green.
//
// This file:
//   1. Asserts the three boot calls appear in `src/server.ts` in the
//      attachClusterManager → attachPeerRegister → startClusterHealthSweep
//      order.
//   2. Asserts `NodeManager.startClusterHealthSweep()` constructs
//      PeriodicSweep with `runOnStart: true` (source-text sentinel).
//   3. Asserts the `_clusterHealthSweep` field slot is declared on
//      NodeManager — catches a refactor that drops the field.
//   4. Behavioral: stubs `distributed-core` PeriodicSweep and confirms
//      calling `startClusterHealthSweep()` constructs the sweep with
//      `runOnStart: true` and a non-null `intervalMs` + `fn`, and that
//      calling `start()` causes `_refreshClusterHealthSnapshot` to be
//      bound as the sweep's fn (so runOnStart actually refreshes the
//      snapshot at boot).

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH      = path.resolve(__dirname, '../src/server.ts');
const NODE_MANAGER_TS_PATH = path.resolve(__dirname, '../src/core/node-manager.ts');

const SERVER_SRC       = fs.readFileSync(SERVER_TS_PATH, 'utf8');
const NODE_MANAGER_SRC = fs.readFileSync(NODE_MANAGER_TS_PATH, 'utf8');

// ────────────────────────────────────────────────────────────────────────────
// 1) Source-text sentinels: server.ts contains the three boot calls in order
// ────────────────────────────────────────────────────────────────────────────

describe('boot-path wire-up: src/server.ts contains attachClusterManager → attachPeerRegister → startClusterHealthSweep in that order (PR-W3.4 regression net)', () => {
    test('calls nodeManager.attachClusterManager(...)', () => {
        expect(SERVER_SRC).toMatch(
            /this\.nodeManager\.attachClusterManager\s*\(/
        );
    });

    test('calls nodeManager.attachPeerRegister(...)', () => {
        expect(SERVER_SRC).toMatch(
            /this\.nodeManager\.attachPeerRegister\s*\(/
        );
    });

    test('calls nodeManager.startClusterHealthSweep()', () => {
        expect(SERVER_SRC).toMatch(
            /this\.nodeManager\.startClusterHealthSweep\s*\(\s*\)/
        );
    });

    test('relative ordering: attachClusterManager precedes attachPeerRegister precedes startClusterHealthSweep', () => {
        // If the sweep is started before the attaches, the very first
        // refresh tick reads null sources and incorrectly reports the
        // cluster as trivially-healthy at N=1.
        const idxAttachCluster  = SERVER_SRC.indexOf('this.nodeManager.attachClusterManager(');
        const idxAttachRegister = SERVER_SRC.indexOf('this.nodeManager.attachPeerRegister(');
        const idxStartSweep     = SERVER_SRC.indexOf('this.nodeManager.startClusterHealthSweep()');

        expect(idxAttachCluster).toBeGreaterThan(-1);
        expect(idxAttachRegister).toBeGreaterThan(-1);
        expect(idxStartSweep).toBeGreaterThan(-1);

        expect(idxAttachCluster).toBeLessThan(idxAttachRegister);
        expect(idxAttachRegister).toBeLessThan(idxStartSweep);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 2) Source-text sentinels: NodeManager declares the slot and starts the
//    sweep with runOnStart: true
// ────────────────────────────────────────────────────────────────────────────

describe('boot-path wire-up: src/core/node-manager.ts declares _clusterHealthSweep slot and constructs PeriodicSweep with runOnStart: true (PR-W3.4 regression net)', () => {
    test('declares _clusterHealthSweep field typed as PeriodicSweep | null', () => {
        // Catches a refactor that drops the field — the start/stop
        // bindings below would still compile against `this as any` but
        // the field would silently be undefined.
        expect(NODE_MANAGER_SRC).toMatch(
            /_clusterHealthSweep\s*:\s*InstanceType<typeof\s+PeriodicSweep>\s*\|\s*null/
        );
    });

    test('startClusterHealthSweep constructs PeriodicSweep({ ..., runOnStart: true, ... })', () => {
        // The runOnStart flag is what causes the FIRST split-brain
        // detection tick to fire immediately at boot rather than
        // CLUSTER_HEALTH_REFRESH_MS later. Without it, a real
        // partition that exists at boot would go undetected for the
        // entire first refresh interval (5s default).
        const m = NODE_MANAGER_SRC.match(
            /startClusterHealthSweep\s*\(\s*\)\s*:\s*void\s*\{[\s\S]{0,800}?new\s+PeriodicSweep\s*\(\s*\{([\s\S]{0,500}?)\}\s*\)/
        );
        expect(m).not.toBeNull();
        expect(m[1]).toMatch(/runOnStart\s*:\s*true/);
        expect(m[1]).toMatch(/intervalMs\s*:\s*CLUSTER_HEALTH_REFRESH_MS/);
        expect(m[1]).toMatch(/fn\s*:\s*\(\s*\)\s*=>\s*this\._refreshClusterHealthSnapshot\s*\(\s*\)/);
    });

    test('startClusterHealthSweep calls .start() on the constructed sweep', () => {
        // Without the .start() call, runOnStart never fires.
        expect(NODE_MANAGER_SRC).toMatch(
            /this\._clusterHealthSweep\.start\s*\(\s*\)/
        );
    });

    test('startClusterHealthSweep is idempotent — second call stops the prior in-flight sweep', () => {
        // A duplicate sweep would double the tick rate and double the
        // partition-detected counter increments.
        expect(NODE_MANAGER_SRC).toMatch(
            /startClusterHealthSweep\s*\(\s*\)\s*:\s*void\s*\{[\s\S]{0,300}?if\s*\(\s*this\._clusterHealthSweep\s*\)\s*\{[\s\S]{0,200}?this\._clusterHealthSweep\.stop\s*\(\s*\)/
        );
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 3) Behavioral: startClusterHealthSweep() installs a non-null sweep handle
//    and the runOnStart:true contract causes _refreshClusterHealthSnapshot
//    to fire on the same tick as the start() call (no CLUSTER_HEALTH_REFRESH_MS
//    wait at boot).
// ────────────────────────────────────────────────────────────────────────────

describe('behavioral wire-up: NodeManager.startClusterHealthSweep() runs the first refresh tick immediately (runOnStart:true) and is idempotent', () => {
    const NodeManager = require('../src/core/node-manager');

    function silentLogger() {
        return { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} };
    }
    function fakeRedis() {
        return {
            ping: jest.fn().mockResolvedValue('PONG'),
            sCard: jest.fn().mockResolvedValue(0),
        };
    }

    afterEach(async () => {
        // No-op: each test stops its own sweep before exiting.
    });

    test('start installs a non-null _clusterHealthSweep handle', async () => {
        const nm = new NodeManager(fakeRedis(), silentLogger());
        expect(nm._clusterHealthSweep).toBeNull();

        nm.startClusterHealthSweep();
        expect(nm._clusterHealthSweep).not.toBeNull();
        expect(typeof nm._clusterHealthSweep.start).toBe('function');
        expect(typeof nm._clusterHealthSweep.stop).toBe('function');

        // Tear down to avoid timer leakage. The DC PeriodicSweep
        // stop() returns a Promise; await it so jest --detectOpenHandles
        // stays clean.
        await nm._clusterHealthSweep.stop();
    });

    test('runOnStart:true contract — _refreshClusterHealthSnapshot fires synchronously at start, NOT after CLUSTER_HEALTH_REFRESH_MS', async () => {
        const nm = new NodeManager(fakeRedis(), silentLogger());
        // No cluster manager / peer register attached — refresh runs
        // anyway with conservative defaults (0 peers, redis reachable
        // via ping fake). N=1 default verdict: healthy. The point of
        // this test isn't the verdict; it's that the refresh ran at
        // all on the first tick. Without runOnStart:true the spy would
        // NOT be called until CLUSTER_HEALTH_REFRESH_MS (5000 ms
        // default) had elapsed — which is exactly the regression we're
        // guarding against.
        const refreshSpy = jest.spyOn(nm, '_refreshClusterHealthSnapshot');

        nm.startClusterHealthSweep();

        // Flush microtasks — runOnStart fires on the same macrotask.
        await Promise.resolve();
        expect(refreshSpy).toHaveBeenCalledTimes(1);

        await nm._clusterHealthSweep.stop();
        refreshSpy.mockRestore();
    });

    test('idempotent: a second startClusterHealthSweep call replaces the prior in-flight sweep (catches double-tick regression)', async () => {
        const nm = new NodeManager(fakeRedis(), silentLogger());

        nm.startClusterHealthSweep();
        const firstSweep = nm._clusterHealthSweep;
        expect(firstSweep).not.toBeNull();
        const stopSpy = jest.spyOn(firstSweep, 'stop');

        nm.startClusterHealthSweep();
        const secondSweep = nm._clusterHealthSweep;

        expect(secondSweep).not.toBe(firstSweep);
        expect(stopSpy).toHaveBeenCalledTimes(1);

        await secondSweep.stop();
    });
});
