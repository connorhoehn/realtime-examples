// test/multi-node/two-node-harness.ts
//
// Two-in-process-node gateway harness.
//
// ----------------------------------------------------------------------------
// What this is
// ----------------------------------------------------------------------------
// Several PR-W2.x specs landed with their own ad-hoc mocks for the second
// node (W2.2 CRDT snapshot gate, W2.3 presence authoritative-reads, W2.4
// sweeper-leader election, W2.5 Redis rate-limiter). None of those tests
// stand up a *real* second node. Week 3's planned 2-pod Fargate smoke is
// too late to discover that multi-node semantics drift.
//
// This harness fills the gap: it spawns two in-process `GatewayNode`
// instances that share a single Redis substrate, so the same Redis
// pub/sub fan-out path (`websocket:route:*`, `websocket:channel:*:nodes`)
// that production uses is exercised. Each node runs a real
// `NodeManager` + `MessageRouter` + `ws.Server` triple — the same three
// collaborators `src/server.ts` wires together at boot.
//
// We deliberately do NOT stand up the full `DistributedWebSocketServer`
// class (the constructor reads `process.env.PORT` once at module load,
// hard-validates COGNITO_*, and the bottom of the file kicks off
// `server.start()` as a side effect on import). Forking child processes
// is rejected because that's the path that already exists in the integration
// suite and it's slow + flaky in CI.
//
// What we re-use:
//   - NodeManager: registers each node in Redis under `websocket:nodes`,
//     populates `websocket:channel:<ch>:nodes` on subscribe, owns the
//     heartbeat sweeper.
//   - MessageRouter: real Redis pub/sub subscribe/publish, real
//     `handleChannelMessage` cross-node fan-out, real
//     `targetNodes`-filtered routing envelope, the `_userIdMirror` Lane 2
//     topic, the channelSequences sweeper.
//   - `ws.Server`: real WebSocket upgrade + frame transport. Each node
//     listens on a dynamically-allocated port so tests can be parallel.
//
// What's omitted (out of scope for this harness):
//   - Cognito auth: clients are wired in as anonymous local clients.
//   - The cluster substrate (`bootstrapGatewayCluster`): owner-aware
//     routing is OFF for the harness so cross-node messaging is driven
//     purely by the Redis pub/sub path. Tests that need ownership
//     semantics can layer the cluster bootstrap on top of the node
//     handles returned here.
//   - PresenceService / ChatService / CRDTService / CallService: tests
//     wire whichever realtime-fanout service they need against the
//     returned `messageRouter` handles.
//
// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------
//
//   const harness = await spawnTwoGatewayNodes({ redisUrl });
//   // harness.nodeA: GatewayNode
//   // harness.nodeB: GatewayNode
//   // harness.redisClient: the shared pub-side client (test owns its
//   //   lifecycle via cleanup())
//   // harness.cleanup(): graceful teardown
//
//   const ws = new WebSocket(harness.nodeA.wsUrl);
//
// Each GatewayNode exposes:
//   - nodeId: string  (distinct across the pair)
//   - port: number  (dynamically allocated)
//   - wsUrl: string  ("ws://127.0.0.1:<port>")
//   - httpServer: http.Server
//   - wss: ws.Server
//   - nodeManager: NodeManager
//   - messageRouter: MessageRouter
//   - redisPublisher, redisSubscriber: redis clients (one pair per node,
//     all four sharing the same Redis URL)
//   - registerClient(clientId, ws, metadata?): convenience wrapper
//   - shutdown(): per-node graceful teardown
//   - forceShutdown(): abrupt close of all client sockets + WS server
//     without notifying the cluster (used by the ownership-handoff test)
//
// ----------------------------------------------------------------------------
// Redis detection (used by sample tests via `isRedisReachable`)
// ----------------------------------------------------------------------------
//
// The harness ASSUMES a live Redis. Tests should gate themselves with
// `await isRedisReachable(redisUrl)` and call `describe.skip` (matching
// the pattern in `test/integration/redis-hot-cache.localstack.test.ts`)
// when it returns false. We don't auto-skip inside `spawnTwoGatewayNodes`
// because a test that asks for a 2-node harness and gets a single-node
// fallback would silently lose its multi-node coverage.

import * as http from 'http';
import { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';
import { createClient } from 'redis';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const NodeManager = require('../../src/core/node-manager');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Logger — silent unless WSG_HARNESS_DEBUG=true.
// Matches the pattern from test/cluster/room-ownership.test.js:silentLogger.
// ---------------------------------------------------------------------------

function makeLogger(label: string): any {
  const debug = process.env.WSG_HARNESS_DEBUG === 'true';
  const noop = () => undefined;
  return {
    debug: debug ? (...args: any[]) => console.log(`[${label}]`, ...args) : noop,
    info: debug ? (...args: any[]) => console.log(`[${label}]`, ...args) : noop,
    warn: debug ? (...args: any[]) => console.warn(`[${label}]`, ...args) : noop,
    error: (...args: any[]) => console.error(`[${label}]`, ...args),
  };
}

// ---------------------------------------------------------------------------
// Redis URL resolution + reachability probe.
// ---------------------------------------------------------------------------

/**
 * Resolve the Redis URL the harness should connect to. Preference order:
 *   1. `opts.redisUrl` (explicit override from the test)
 *   2. `REDIS_URL` env var (canonical name used across the platform)
 *   3. `REDIS_ENDPOINT` env var (legacy alias used by older integration
 *      tests like test/integration/redis-hot-cache.localstack.test.ts)
 *   4. `redis://localhost:6379` (final fallback)
 *
 * Returns null only when the caller explicitly passed `redisUrl: null` —
 * which the harness rejects up front so tests don't accidentally run
 * single-node when they asked for two.
 */
export function resolveRedisUrl(opts: { redisUrl?: string | null } = {}): string | null {
  if (opts.redisUrl === null) return null;
  if (typeof opts.redisUrl === 'string' && opts.redisUrl.length > 0) return opts.redisUrl;
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  if (process.env.REDIS_ENDPOINT) {
    const ep = process.env.REDIS_ENDPOINT;
    return ep.startsWith('redis://') || ep.startsWith('rediss://')
      ? ep
      : `redis://${ep}:6379`;
  }
  return 'redis://localhost:6379';
}

/**
 * Probe whether a Redis instance is reachable at the given URL. Used by
 * tests to decide whether to `describe.skip` cleanly when no substrate
 * is available — matches the skip pattern in
 * test/integration/redis-hot-cache.localstack.test.ts.
 *
 * The probe opens a one-shot client, PINGs, and disconnects. Failures
 * (refused, timeout, malformed URL) all collapse to `false` — the
 * caller doesn't need to distinguish.
 */
export async function isRedisReachable(redisUrl?: string | null): Promise<boolean> {
  const url = redisUrl || resolveRedisUrl();
  if (!url) return false;
  let client: any = null;
  try {
    client = createClient({
      url,
      socket: {
        connectTimeout: 2000,
        // Don't retry — we want a fast yes/no answer.
        reconnectStrategy: false as any,
      },
    });
    // Suppress error events; we only care about whether PING returns.
    client.on('error', () => undefined);
    await client.connect();
    const pong = await client.ping();
    return pong === 'PONG';
  } catch (_err) {
    return false;
  } finally {
    if (client) {
      try {
        await client.quit();
      } catch (_e) { /* swallow */ }
      try {
        if (client.isOpen) await client.disconnect();
      } catch (_e) { /* swallow */ }
    }
  }
}

/**
 * Standard skip message — surfaced by tests that gate themselves on
 * `isRedisReachable` so the operator sees a clear next step.
 */
export const REDIS_SKIP_MESSAGE =
  'multi-node tests require a Redis substrate; set REDIS_URL (or REDIS_ENDPOINT) ' +
  'or run a local Redis (docker run -p 6379:6379 redis:7-alpine)';

// ---------------------------------------------------------------------------
// GatewayNode — single in-process node.
// ---------------------------------------------------------------------------

export interface GatewayNodeOpts {
  redisUrl: string;
  nodeLabel: string;
  port?: number; // 0 = dynamic
}

export class GatewayNode {
  public nodeId!: string;
  public port!: number;
  public wsUrl!: string;
  public httpServer!: http.Server;
  public wss!: WebSocketServer;
  public nodeManager: any;
  public messageRouter: any;
  public redisPublisher: any;
  public redisSubscriber: any;
  private _label: string;
  private _logger: any;
  private _shutdownCalled = false;

  constructor(label: string) {
    this._label = label;
    this._logger = makeLogger(label);
  }

  /**
   * Bring the node up: wire Redis clients, register with the cluster
   * (via NodeManager.registerNode), construct the MessageRouter, and
   * start an HTTP+WS server on `opts.port` (or a dynamic port when 0).
   * Resolves once `nodeManager.readinessProbeReady()` returns true.
   */
  async start(opts: GatewayNodeOpts): Promise<void> {
    // ---- Redis publisher + subscriber. One pair per node — production
    // does the same. Both clients point at the same Redis URL so the two
    // nodes share a substrate.
    this.redisPublisher = createClient({ url: opts.redisUrl });
    this.redisSubscriber = createClient({ url: opts.redisUrl });
    this.redisPublisher.on('error', (err: any) => {
      this._logger.warn('redis publisher error', err && err.message);
    });
    this.redisSubscriber.on('error', (err: any) => {
      this._logger.warn('redis subscriber error', err && err.message);
    });
    await this.redisPublisher.connect();
    await this.redisSubscriber.connect();

    // ---- NodeManager: registers in `websocket:nodes` and starts the
    // heartbeat sweeper. We override generateNodeId via the label so
    // both nodes have distinct + readable ids in test logs.
    this.nodeManager = new NodeManager(this.redisPublisher, this._logger);
    // The auto-generated id is `${hostname}-${pid}-${ts}-${random}`. We
    // overwrite with a label-prefixed id BEFORE registerNode so the
    // Redis keys (`websocket:node:<id>:*`) carry the label too.
    this.nodeManager.nodeId = `${opts.nodeLabel}-${this.nodeManager.nodeId.split('-').slice(-2).join('-')}`;
    this.nodeManager.nodeInfo.nodeId = this.nodeManager.nodeId;
    this.nodeId = this.nodeManager.nodeId;
    await this.nodeManager.registerNode();

    // ---- MessageRouter: real Redis pub/sub subscribe + handleChannelMessage.
    // Pass null for sessionService + pubSub (the harness exercises the raw
    // redis-client path; pubSub adds a layer that isn't needed for the
    // canonical cross-node test).
    this.messageRouter = new MessageRouter(
      this.nodeManager,
      this.redisPublisher,
      this.redisSubscriber,
      this._logger,
      null,
      null,
    );

    // ---- HTTP + WS server. Port 0 = OS picks a free port (matches the
    // dynamic-port hard requirement in the spec).
    this.httpServer = http.createServer((_req, res) => {
      res.writeHead(404).end();
    });
    this.wss = new WebSocketServer({ server: this.httpServer });

    // Each upgrade gets a synthetic clientId. Tests can either let the
    // harness auto-assign (when they connect via WebSocket()) or pre-call
    // `registerClient` if they want a known id.
    this.wss.on('connection', (ws: WebSocket, req) => {
      const url = new URL(req.url || '/', 'http://x');
      const clientId = url.searchParams.get('clientId')
        || `${this._label}-c${Math.random().toString(36).slice(2, 8)}`;
      const userId = url.searchParams.get('userId') || undefined;
      this.registerClient(clientId, ws as any, {
        userContext: userId ? { userId } : undefined,
      });

      ws.on('close', () => {
        // Fire-and-forget — same semantics as src/server.ts on close.
        void this.messageRouter.unregisterLocalClient(clientId);
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
    });
    const addr = this.httpServer.address() as AddressInfo;
    this.port = addr.port;
    this.wsUrl = `ws://127.0.0.1:${this.port}`;

    // Match server.ts:2868 — flip the HTTP-ready bit so
    // readinessProbeReady() returns true. No clusterManager is attached
    // (single-node legacy path) so the probe is gated only on httpReady
    // + the registerNode success above.
    if (typeof this.nodeManager.markHttpReady === 'function') {
      this.nodeManager.markHttpReady(true);
    }

    // Wait for the probe to flip green. The harness contract asks for
    // this so a test can synchronously assume the node is serving.
    await this._waitForReady();
  }

  /**
   * Poll `nodeManager.readinessProbeReady()` with a hard ceiling. In
   * practice this returns immediately after markHttpReady — the wait
   * loop exists so that future cluster-substrate integrations (where
   * the probe also gates on `clusterManager.state === 'joined'`) work
   * without touching the harness.
   */
  private async _waitForReady(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ready = typeof this.nodeManager.readinessProbeReady === 'function'
        ? this.nodeManager.readinessProbeReady()
        : true;
      if (ready) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(
      `[${this._label}] node did not reach ready state within ${timeoutMs}ms`,
    );
  }

  /**
   * Register a local WS as a client of this node's MessageRouter.
   * Exposed so tests that want to drive the router directly (instead
   * of via `new WebSocket(node.wsUrl)`) can do so.
   */
  registerClient(clientId: string, ws: WebSocket, metadata: any = {}): void {
    this.messageRouter.registerLocalClient(clientId, ws, metadata);
  }

  /**
   * Graceful teardown — matches the order used by server.ts:2728.
   */
  async shutdown(): Promise<void> {
    if (this._shutdownCalled) return;
    this._shutdownCalled = true;

    // 1. Close all client sockets so they get a normal 1001.
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.close(1001, 'harness shutdown'); } catch (_e) { /* noop */ }
      }
      await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    }
    // 2. Drain the HTTP server.
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
    }
    // 3. Let the message-router finish any in-flight deferred unregisters
    //    so the channelToClients index drains cleanly before the node
    //    deregisters from Redis (otherwise the test sees stale entries).
    if (this.messageRouter && typeof this.messageRouter.drainPendingUnregisters === 'function') {
      try { await this.messageRouter.drainPendingUnregisters(); } catch (_e) { /* noop */ }
    }
    // 4. NodeManager.shutdown removes us from the Redis cluster set + DELs
    //    all derived keys. This is what triggers the peer's view of "we're
    //    gone" and lets the ownership-handoff test observe it.
    if (this.nodeManager) {
      try { await this.nodeManager.shutdown(); } catch (_e) { /* noop */ }
    }
    // 5. Close Redis last — the publisher subscribes to the user-client
    //    mirror topic, so we need it alive through the steps above.
    if (this.redisSubscriber) {
      try { await this.redisSubscriber.quit(); } catch (_e) { /* noop */ }
    }
    if (this.redisPublisher) {
      try { await this.redisPublisher.quit(); } catch (_e) { /* noop */ }
    }
  }

  /**
   * Abrupt teardown — slams the WS server + Redis connections shut WITHOUT
   * calling `nodeManager.shutdown()`. Used by the ownership-handoff sample
   * test to simulate a hard crash where the leaving-LEAVING gossip never
   * fires; the peer must reclaim ownership via the heartbeat-TTL path.
   *
   * The Redis-side `websocket:node:<id>:heartbeat` key has a TTL of
   * HEARTBEAT_EXPIRE_SEC seconds; tests that drive this method should
   * either fast-forward time, advance fake timers, or directly DEL the
   * heartbeat key to observe handoff within a sensible test budget.
   */
  async forceShutdown(): Promise<void> {
    if (this._shutdownCalled) return;
    this._shutdownCalled = true;
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.terminate(); } catch (_e) { /* noop */ }
      }
      try { this.wss.close(); } catch (_e) { /* noop */ }
    }
    if (this.httpServer) {
      try { this.httpServer.close(); } catch (_e) { /* noop */ }
    }
    // Stop the heartbeat sweeper so the peer sees the heartbeat key
    // expire naturally instead of being refreshed forever.
    if (this.nodeManager && this.nodeManager.heartbeatSweep) {
      try { await this.nodeManager.heartbeatSweep.stop(); } catch (_e) { /* noop */ }
      this.nodeManager.heartbeatSweep = null;
    }
    if (this.redisSubscriber) {
      try { await this.redisSubscriber.quit(); } catch (_e) { /* noop */ }
    }
    if (this.redisPublisher) {
      try { await this.redisPublisher.quit(); } catch (_e) { /* noop */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Harness factory.
// ---------------------------------------------------------------------------

export interface TwoNodeHarness {
  nodeA: GatewayNode;
  nodeB: GatewayNode;
  redisClient: any; // shared probe client (test reads/writes Redis directly)
  redisUrl: string;
  cleanup: () => Promise<void>;
}

export interface SpawnTwoOpts {
  redisUrl?: string;
  /** Test-friendly env knob. Defaults to 'test'; harness sets NODE_ENV to this for the spawn duration. */
  env?: string;
  /** Optional explicit ports. Leave undefined for dynamic. */
  ports?: { a?: number; b?: number };
}

/**
 * Spawn two in-process gateway nodes against a shared Redis substrate.
 *
 * Sets the env vars the underlying components key off:
 *   - WSG_CLUSTER_SIZE=2 (read by cluster-bootstrap)
 *   - WSG_ENABLE_OWNERSHIP_ROUTING=false (the harness exercises the
 *     Redis pub/sub fan-out path; tests that want owner-aware routing
 *     can flip this back on themselves)
 *
 * Throws if Redis is not reachable — callers should pre-gate with
 * `await isRedisReachable(redisUrl)` and `describe.skip` cleanly.
 */
export async function spawnTwoGatewayNodes(
  opts: SpawnTwoOpts = {},
): Promise<TwoNodeHarness> {
  const redisUrl = resolveRedisUrl({ redisUrl: opts.redisUrl }) as string;
  if (!redisUrl) {
    throw new Error('spawnTwoGatewayNodes: no Redis URL resolved');
  }

  const reachable = await isRedisReachable(redisUrl);
  if (!reachable) {
    throw new Error(
      `spawnTwoGatewayNodes: Redis at ${redisUrl} is not reachable. ${REDIS_SKIP_MESSAGE}`,
    );
  }

  // Env-var setup for any module that reads them at construction time.
  // Snapshot the prior values so cleanup() can restore them — leaving
  // WSG_CLUSTER_SIZE=2 stuck on after the harness exits would break
  // single-node tests that run later in the same worker.
  const prevEnv: Record<string, string | undefined> = {
    WSG_CLUSTER_SIZE: process.env.WSG_CLUSTER_SIZE,
    WSG_ENABLE_OWNERSHIP_ROUTING: process.env.WSG_ENABLE_OWNERSHIP_ROUTING,
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.WSG_CLUSTER_SIZE = '2';
  // Default OFF for the harness. The default for the gateway is ON
  // (PR-W1.2, 2026-05-25), but owner-aware routing requires a fully-
  // wired RoomOwnershipService + PeerMessaging substrate which the
  // harness intentionally omits. The Redis pub/sub fan-out path
  // (sendToChannel → publish to `websocket:route:<ch>`) is what the
  // canonical cross-node test exercises.
  process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
  if (opts.env) process.env.NODE_ENV = opts.env;

  const nodeA = new GatewayNode('A');
  const nodeB = new GatewayNode('B');

  let probeClient: any = null;
  try {
    await nodeA.start({ redisUrl, nodeLabel: 'A', port: opts.ports?.a });
    await nodeB.start({ redisUrl, nodeLabel: 'B', port: opts.ports?.b });
    probeClient = createClient({ url: redisUrl });
    probeClient.on('error', () => undefined);
    await probeClient.connect();
  } catch (err) {
    // Roll back any partial startup so we don't leak ports / Redis sockets.
    try { await nodeB.shutdown(); } catch (_e) { /* noop */ }
    try { await nodeA.shutdown(); } catch (_e) { /* noop */ }
    if (probeClient) {
      try { await probeClient.quit(); } catch (_e) { /* noop */ }
    }
    _restoreEnv(prevEnv);
    throw err;
  }

  if (nodeA.nodeId === nodeB.nodeId) {
    // Safety net — both nodes should never share an id, but if a future
    // change to generateNodeId breaks the invariant the cross-node test
    // would silently pass because `targetNodes.includes(myId)` matches.
    await nodeB.shutdown();
    await nodeA.shutdown();
    await probeClient.quit();
    _restoreEnv(prevEnv);
    throw new Error('spawnTwoGatewayNodes: nodes ended up with identical nodeIds');
  }

  const cleanup = async (): Promise<void> => {
    try { await nodeB.shutdown(); } catch (_e) { /* noop */ }
    try { await nodeA.shutdown(); } catch (_e) { /* noop */ }
    if (probeClient) {
      try { await probeClient.quit(); } catch (_e) { /* noop */ }
    }
    _restoreEnv(prevEnv);
  };

  return { nodeA, nodeB, redisClient: probeClient, redisUrl, cleanup };
}

function _restoreEnv(prev: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
}

// ---------------------------------------------------------------------------
// Single-node harness — N=1 fast path.
// ---------------------------------------------------------------------------
//
// Many Redis-backed paths in the gateway (rate-limiter, sessions, channel
// sequences, peer-register) have an N=1 fast path that bypasses Redis when
// `WSG_CLUSTER_SIZE=1`. The perf benchmark in
// test/multi-node/perf-cluster-size-comparison.test.js needs to compare
// per-op latency under both modes — this helper is the N=1 counterpart to
// `spawnTwoGatewayNodes`, structured identically so the bench can swap
// harnesses without further branching.
//
// We still require Redis at spawn time because `GatewayNode.start()` always
// connects a publisher + subscriber pair (matching production wiring) — the
// distinction is `WSG_CLUSTER_SIZE=1`, which tells downstream components
// (NodeManager fast paths, cluster-bootstrap) they're running solo.

export interface OneNodeHarness {
  node: GatewayNode;
  redisClient: any;
  redisUrl: string;
  cleanup: () => Promise<void>;
}

export interface SpawnOneOpts {
  redisUrl?: string;
  env?: string;
  port?: number;
}

/**
 * Spawn one in-process gateway node against Redis. Mirrors the two-node
 * factory shape — caller gets `node`, `redisClient`, `cleanup()`. The
 * benchmark test uses this to measure the N=1 fast-path latency on the
 * same hot path (registerLocalClient → subscribeToChannel → sendToChannel
 * → broadcastToLocalChannel).
 *
 * Sets WSG_CLUSTER_SIZE=1 + WSG_ENABLE_OWNERSHIP_ROUTING=false (the latter
 * matches the 2-node harness default; the bench is measuring the
 * publish/fan-out path, not owner-aware routing).
 */
export async function spawnSingleGatewayNode(
  opts: SpawnOneOpts = {},
): Promise<OneNodeHarness> {
  const redisUrl = resolveRedisUrl({ redisUrl: opts.redisUrl }) as string;
  if (!redisUrl) {
    throw new Error('spawnSingleGatewayNode: no Redis URL resolved');
  }

  const reachable = await isRedisReachable(redisUrl);
  if (!reachable) {
    throw new Error(
      `spawnSingleGatewayNode: Redis at ${redisUrl} is not reachable. ${REDIS_SKIP_MESSAGE}`,
    );
  }

  const prevEnv: Record<string, string | undefined> = {
    WSG_CLUSTER_SIZE: process.env.WSG_CLUSTER_SIZE,
    WSG_ENABLE_OWNERSHIP_ROUTING: process.env.WSG_ENABLE_OWNERSHIP_ROUTING,
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.WSG_CLUSTER_SIZE = '1';
  process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
  if (opts.env) process.env.NODE_ENV = opts.env;

  const node = new GatewayNode('S');

  let probeClient: any = null;
  try {
    await node.start({ redisUrl, nodeLabel: 'S', port: opts.port });
    probeClient = createClient({ url: redisUrl });
    probeClient.on('error', () => undefined);
    await probeClient.connect();
  } catch (err) {
    try { await node.shutdown(); } catch (_e) { /* noop */ }
    if (probeClient) {
      try { await probeClient.quit(); } catch (_e) { /* noop */ }
    }
    _restoreEnv(prevEnv);
    throw err;
  }

  const cleanup = async (): Promise<void> => {
    try { await node.shutdown(); } catch (_e) { /* noop */ }
    if (probeClient) {
      try { await probeClient.quit(); } catch (_e) { /* noop */ }
    }
    _restoreEnv(prevEnv);
  };

  return { node, redisClient: probeClient, redisUrl, cleanup };
}
