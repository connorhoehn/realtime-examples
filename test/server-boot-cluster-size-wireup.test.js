// test/server-boot-cluster-size-wireup.test.js
//
// Boot-path regression net for audit #15 (sev-3) — the
// `WSG_CLUSTER_SIZE → MessageRouter.clusterSize → INCR channel:seq:<channel>`
// wire that flips the channelSequences subsystem from per-node in-memory
// counters to a cluster-wide atomic Redis INCR at N>=2.
//
// The behavioral coverage at `test/core/channel-sequences-redis.test.js`
// constructs MessageRouter directly with `{ clusterSize: 2 }` and exercises
// the Redis path. It does NOT touch `src/server.ts` and would stay green
// through any of:
//   - dropping `process.env.WSG_CLUSTER_SIZE` from the boot path,
//   - renaming the constructor option key (`clusterSize` → `nodeCount`),
//   - reordering the env read AFTER the `new MessageRouter(...)` call,
//   - drifting the clamp default from `1` to `0` (would silently disable
//     the Redis path AND mis-classify any negative / NaN parse as the
//     in-memory fast path even at intended N>=2),
//   - drifting the cluster-mode gate predicate in MessageRouter from
//     `>= 2` to `>= 1` (would burn Redis at N=1) or `>= 3` (would skip
//     Redis at N=2).
//
// Each of those regressions would leave the gateway shipping with
// sequence-number drift hidden behind a green unit suite. This sentinel
// pins the source shapes that connect the env read to the runtime gate.
//
// Same pattern as:
//   - test/server-boot-ownership-gated-wireup.test.js (hub#1390)
//   - test/server-boot-sweeper-leader-wireup.test.js (hub#1414)
//   - test/server-boot-cluster-health-sweep-wireup.test.js (hub#1431)
//   - test/server-boot-http-ready-ordering.test.js (hub#1435)
//   - test/server-boot-health-ready-route-dispatch.test.js (hub#1440)
//
// If you refactor the wiring intentionally (e.g. lift the env read into
// a config module, rename the constructor option), update the regex
// sentinels below to match the new shape.

'use strict';

const fs           = require('fs');
const path         = require('path');
const EventEmitter = require('events');

const SERVER_TS_PATH        = path.resolve(__dirname, '../src/server.ts');
const MESSAGE_ROUTER_TS     = path.resolve(__dirname, '../src/core/message-router.ts');
const SERVER_SRC            = fs.readFileSync(SERVER_TS_PATH, 'utf8');
const MESSAGE_ROUTER_SRC    = fs.readFileSync(MESSAGE_ROUTER_TS, 'utf8');

const MessageRouter = require('../src/core/message-router');

describe('boot-path wire-up: WSG_CLUSTER_SIZE → MessageRouter constructor → channelSequences INCR gate (audit #15)', () => {
    describe('src/server.ts — env read + pass-through', () => {
        test('reads process.env.WSG_CLUSTER_SIZE at least once', () => {
            // Catches an accidental drop of the env read (which would leave
            // _routerClusterSize permanently at the default-1 path).
            expect(SERVER_SRC).toMatch(/process\.env\.WSG_CLUSTER_SIZE\b/);
        });

        test('preserves the audit #15 contract comment / rationale', () => {
            // The "why" must survive a refactor so the next reader knows
            // not to drop the env read as dead code.
            expect(SERVER_SRC).toMatch(/audit\s*#15/);
            expect(SERVER_SRC).toMatch(/INCR\s+channel:seq:/);
        });

        test('parses WSG_CLUSTER_SIZE through a finite/>=1/floor clamp with default 1', () => {
            // Pin the exact clamp shape currently in server.ts:395-398:
            //   const _clusterSizeRaw = Number(process.env.WSG_CLUSTER_SIZE);
            //   const _routerClusterSize = Number.isFinite(_clusterSizeRaw) && _clusterSizeRaw >= 1
            //       ? Math.floor(_clusterSizeRaw)
            //       : 1;
            // Catches:
            //   - default flip 1 → 0 (would let the >=2 gate silently
            //     disable on a NaN parse instead of staying on the safe
            //     in-memory path),
            //   - dropping isFinite() (NaN < 1 is false → undefined branch),
            //   - dropping Math.floor() (would let a fractional env value
            //     reach the constructor and break a strict equality
            //     comparison later).
            expect(SERVER_SRC).toMatch(
                /Number\(\s*process\.env\.WSG_CLUSTER_SIZE\s*\)/
            );
            expect(SERVER_SRC).toMatch(
                /Number\.isFinite\([\s\S]{0,80}?\)\s*&&\s*[\s\S]{0,80}?>=\s*1[\s\S]{0,200}?Math\.floor\([\s\S]{0,80}?\)\s*:\s*1\b/
            );
        });

        test('new MessageRouter(...) receives a { clusterSize: ... } option bag', () => {
            // The bag is positional arg 7 (after nodeManager, redisPublisher,
            // redisSubscriber, logger, sessionService, pubSub).
            // Slice from `new MessageRouter(` to the next 1200 chars so we
            // capture the full multi-line constructor call.
            const idx = SERVER_SRC.indexOf('new MessageRouter(');
            expect(idx).toBeGreaterThan(0);
            const block = SERVER_SRC.slice(idx, idx + 1200);
            expect(block).toMatch(/\bclusterSize\s*:/);
        });

        test('env read precedes the new MessageRouter(...) call lexically', () => {
            // Catches a refactor that reorders the env read after the
            // constructor — the constructor would then receive `undefined`
            // and silently revert to the default-1 in-memory path even at
            // intended N>=2.
            const envIdx    = SERVER_SRC.indexOf('process.env.WSG_CLUSTER_SIZE');
            const ctorIdx   = SERVER_SRC.indexOf('new MessageRouter(');
            expect(envIdx).toBeGreaterThan(0);
            expect(ctorIdx).toBeGreaterThan(0);
            expect(envIdx).toBeLessThan(ctorIdx);
        });
    });

    describe('src/core/message-router.ts — constructor option + cluster-mode gate', () => {
        test('constructor signature accepts options: { clusterSize?: number } = {}', () => {
            // Catches a rename of the option key (would silently let
            // server.ts pass undefined and revert to default-1) or drop of
            // the default-{} (would crash on the no-arg unit-test path).
            expect(MESSAGE_ROUTER_SRC).toMatch(
                /options\s*:\s*\{\s*clusterSize\s*\?\s*:\s*number\s*(;[^}]*)?\}\s*=\s*\{\s*\}/
            );
        });

        test('constructor assigns this._clusterSize via the same finite/>=1/floor/default-1 clamp', () => {
            // Mirrors the server.ts clamp so a refactor that drifts ONE
            // side without the other is impossible to ship green.
            expect(MESSAGE_ROUTER_SRC).toMatch(
                /this\._clusterSize\s*=\s*Number\.isFinite\([\s\S]{0,120}?options\.clusterSize[\s\S]{0,120}?\)\s*&&\s*[\s\S]{0,160}?>=\s*1[\s\S]{0,200}?Math\.floor\([\s\S]{0,120}?\)\s*:\s*1\b/
            );
        });

        test('isSeqRedisBacked() requires this._clusterSize >= 2 (cluster-mode threshold)', () => {
            // Pins the N>=2 gate. Drift to >=1 would burn Redis on every
            // single-node deploy; drift to >=3 would skip Redis at N=2 and
            // let two replicas race their in-memory counters.
            const idx = MESSAGE_ROUTER_SRC.indexOf('isSeqRedisBacked(');
            expect(idx).toBeGreaterThan(0);
            const block = MESSAGE_ROUTER_SRC.slice(idx, idx + 800);
            expect(block).toMatch(/this\._clusterSize\s*>=\s*2\b/);
        });

        test('REDIS_SEQ_KEY_PREFIX is the canonical "channel:seq:" string (cluster-wide key contract)', () => {
            // Catches an accidental rename of the key prefix. The prefix is
            // a cross-version contract: a refactor that changes it without
            // a migration would isolate each gateway version's counter
            // into a separate Redis key, defeating the cluster-wide
            // monotonic guarantee at the moment of the rolling deploy.
            expect(MESSAGE_ROUTER_SRC).toMatch(
                /REDIS_SEQ_KEY_PREFIX\s*=\s*['"]channel:seq:['"]/
            );
        });
    });

    describe('behavioral sanity — MessageRouter respects the clusterSize option', () => {
        // Light-touch behavioral assertions on the constructor + gate so a
        // future change to the clamp can't silently regress the N=1 fast
        // path or the N>=2 Redis path. Full INCR coverage lives in
        // test/core/channel-sequences-redis.test.js — this just confirms
        // the wire reaches the gate.

        const noopLogger = { debug() {}, info() {}, warn() {}, error() {} };

        function minimalNodeManager() {
            return {
                nodeId: 'node-test',
                registerClient: () => {},
                unregisterClient: async () => undefined,
                subscribeClientToChannel: async () => undefined,
                unsubscribeClientFromChannel: async () => undefined,
                getClientsForChannel: () => new Set(),
                getNodesForChannel: async () => [],
            };
        }

        function minimalRedisStub() {
            // A Redis publisher with INCR available — necessary for
            // isSeqRedisBacked() to return true. expire is best-effort.
            // Extends EventEmitter so MessageRouter's
            // setupRedisHealthMonitoring() can attach its `on('error', ...)`
            // listener without throwing — same shape used by
            // test/core/channel-sequences-redis.test.js::makeSharedRedis().
            const ee = new EventEmitter();
            ee.subscribe   = async () => undefined;
            ee.unsubscribe = async () => undefined;
            ee.publish     = async () => 0;
            ee.incr        = async () => 1;
            ee.expire      = async () => 1;
            return ee;
        }

        test('clusterSize=1 keeps isSeqRedisBacked() false (in-memory fast path)', () => {
            const router = new MessageRouter(
                minimalNodeManager(),
                minimalRedisStub(),
                minimalRedisStub(),
                noopLogger,
                null,
                null,
                { clusterSize: 1 },
            );
            // redisAvailable defaults to true at construction, so the only
            // false-axis here is clusterSize < 2.
            expect(router.isSeqRedisBacked()).toBe(false);
        });

        test('clusterSize=2 flips isSeqRedisBacked() to true (Redis INCR path)', () => {
            const router = new MessageRouter(
                minimalNodeManager(),
                minimalRedisStub(),
                minimalRedisStub(),
                noopLogger,
                null,
                null,
                { clusterSize: 2 },
            );
            expect(router.isSeqRedisBacked()).toBe(true);
        });

        test('missing options bag (omitted 7th arg) clamps to default-1 (safe in-memory fast path)', () => {
            // Catches a regression where the constructor signature loses
            // the `= {}` default. Without the default a no-arg call would
            // throw on `options.clusterSize`, but the safer failure mode
            // we want to pin is the default-1 path (so existing unit
            // tests that omit the bag keep working).
            const router = new MessageRouter(
                minimalNodeManager(),
                minimalRedisStub(),
                minimalRedisStub(),
                noopLogger,
                null,
                null,
                // no 7th arg — relies on `= {}` default
            );
            expect(router.isSeqRedisBacked()).toBe(false);
            expect(router._clusterSize).toBe(1);
        });

        test('clusterSize=0 / NaN / negative all clamp to default-1 (no accidental cluster-mode enable)', () => {
            for (const bad of [{ clusterSize: 0 }, { clusterSize: -3 }, { clusterSize: NaN }, { clusterSize: 'two' }]) {
                const router = new MessageRouter(
                    minimalNodeManager(),
                    minimalRedisStub(),
                    minimalRedisStub(),
                    noopLogger,
                    null,
                    null,
                    bad,
                );
                expect(router._clusterSize).toBe(1);
                expect(router.isSeqRedisBacked()).toBe(false);
            }
        });
    });
});
