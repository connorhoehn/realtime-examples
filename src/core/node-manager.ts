// core/node-manager.ts
import crypto from 'crypto';
import os from 'os';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_EXPIRE_SEC,
  CHANNEL_NODES_CACHE_TTL_MS,
} from '../config/constants';
import { recordClusterMemberCount } from '../observability/metrics';
import {
  clusterHealth,
  emitSplitBrainMetric,
  ClusterHealthSnapshot,
  formationGraceMs,
  inFormationGrace,
} from '../cluster/cluster-health';

// PR-W3.4 — how often to refresh the cached cluster-health snapshot.
// /ready and /health read the cached snapshot synchronously so the
// probe never blocks on Redis I/O. Override via env var for tests.
const CLUSTER_HEALTH_REFRESH_MS = Number(process.env.WSG_CLUSTER_HEALTH_REFRESH_MS) > 0
  ? Number(process.env.WSG_CLUSTER_HEALTH_REFRESH_MS)
  : 5000;

// Uses require() so CommonJS module resolution path in tsconfig.server.json
// can find it without needing full NodeNext exports-map support.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PeriodicSweep } = require('distributed-core') as {
  PeriodicSweep: new (opts: {
    intervalMs: number;
    fn: () => void | Promise<void>;
    runOnStart?: boolean;
    onError?: (err: unknown) => void;
  }) => { start(): void; stop(): Promise<void> };
};

/**
 * Per-client keys are written by whichever node a client (re)connects to, so
 * a node dropping an old socket must not delete what a newer holder wrote.
 * Check and delete are one step: a resume can land between two commands.
 */
const RELEASE_CLIENT_LUA = [
  "local holder = redis.call('GET', KEYS[1])",
  'if holder and holder ~= ARGV[1] then return 0 end',
  "redis.call('DEL', unpack(KEYS))",
  'return 1',
].join('\n');
const RELEASE_USER_CLIENT_LUA = [
  "local holder = redis.call('HGET', KEYS[1], ARGV[1])",
  'if holder and holder ~= ARGV[2] then return 0 end',
  "return redis.call('HDEL', KEYS[1], ARGV[1])",
].join('\n');

/** The user of a stored client metadata hash (`userContext` is JSON). */
function userIdOfMetadata(metadata: Record<string, string> | null): string | null {
  if (!metadata) return null;
  try {
    const userId = JSON.parse(metadata.userContext ?? 'null')?.userId;
    return typeof userId === 'string' && userId.length > 0 ? userId : null;
  } catch {
    return null;
  }
}

/**
 * Manages node registration, client mapping, and message routing in a distributed WebSocket system
 */
class NodeManager {
  redis: any;
  logger: any;
  nodeId: string;
  nodeInfo: Record<string, any>;
  heartbeatSweep: InstanceType<typeof PeriodicSweep> | null;
  shutdownHandlers: Array<() => Promise<void>>;
  keys: {
    nodes: string;
    nodeInfo: (nodeId: string) => string;
    nodeClients: (nodeId: string) => string;
    clientNode: (clientId: string) => string;
    channelNodes: (channel: string) => string;
    nodeChannels: (nodeId: string) => string;
    nodeHeartbeat: (nodeId: string) => string;
    userClients: (userId: string) => string;
  };
  channelNodesCache: Map<string, { nodes: string[]; expiry: number }>;
  CHANNEL_NODES_CACHE_TTL_MS: number;
  channelToClients: Map<string, Set<string>>;
  /**
   * NFR #88 (loop 13): what this node wrote to Redis, kept locally so the
   * heartbeat can write it again when Redis has lost it (restart without
   * persistence, flush). clientId -> metadata / userId.
   */
  private readonly localClients = new Map<string, Record<string, string>>();
  private readonly localUserOf = new Map<string, string>();
  private registeredOnce = false;
  // PR-W1.5: cluster substrate handles for the readiness probe gate. Wired
  // post-bootstrap via attachClusterManager(). Both null in single-node
  // legacy mode and in tests that bypass the cluster substrate; in that
  // case readinessProbeReady() returns true after registerNode succeeds.
  _clusterManager: any;
  _expectedClusterSize: number;
  _httpReady: boolean;
  // PR-W3.4 — split-brain detection: cached cluster-health snapshot
  // (gossip + Redis-register + Redis reachability) plus the refresh
  // sweep that keeps it warm. The snapshot is the source of truth
  // for /ready and /health so probe handlers never do blocking I/O.
  _peerRegister: any;
  _clusterHealthSnapshot: ClusterHealthSnapshot;
  _clusterHealthSweep: InstanceType<typeof PeriodicSweep> | null;
  _clusterHealthLastRefreshAt: number;
  /**
   * Other gateway nodes with a live heartbeat (`websocket:nodes` members whose
   * `websocket:node:<id>:heartbeat` exists), self excluded; null until the
   * first heartbeat tick has counted. Independent of the gossip / peer
   * register, which are off when a pod has no POD_IP.
   */
  _liveHeartbeatPeers: number | null;
  /**
   * Last time a lookup found ANOTHER node's heartbeat alive (ms epoch; 0 =
   * never). Fresher than the 30 s tick: right after a scale-up the old pod's
   * tick count is still 0, but the lookup that found the new pod's client has
   * just proved the peer is alive.
   */
  _lastRemoteNodeAliveAt: number;

  constructor(redisClient: any, logger: any) {
    this.redis = redisClient;
    this.logger = logger;
    this.nodeId = this.generateNodeId();
    this.nodeInfo = this.getNodeInfo();
    this.heartbeatSweep = null;
    this.shutdownHandlers = [];

    // Redis key patterns
    this.keys = {
      nodes: 'websocket:nodes',
      nodeInfo: (nodeId: string) => `websocket:node:${nodeId}:info`,
      nodeClients: (nodeId: string) => `websocket:node:${nodeId}:clients`,
      clientNode: (clientId: string) => `websocket:client:${clientId}:node`,
      channelNodes: (channel: string) => `websocket:channel:${channel}:nodes`,
      nodeChannels: (nodeId: string) => `websocket:node:${nodeId}:channels`,
      nodeHeartbeat: (nodeId: string) => `websocket:node:${nodeId}:heartbeat`,
      // wsg cross-node userId index: HSET userClients(userId) <clientId> <nodeId>
      // Hash form chosen over set-of-JSON so per-client removal stays O(1) via
      // HDEL and the resulting lookup is a single HGETALL per userId.
      userClients: (userId: string) => `websocket:user:${userId}:clients`,
    };

    // Local in-memory cache for channel -> nodes mapping to reduce Redis SMEMBERS calls.
    this.channelNodesCache = new Map();
    this.CHANNEL_NODES_CACHE_TTL_MS = CHANNEL_NODES_CACHE_TTL_MS;

    // Reverse index: channel -> Set<clientId> for O(1) lookups during broadcasting.
    this.channelToClients = new Map();

    // PR-W1.5 readiness state. Attached lazily; defaults make the probe
    // optimistic until something explicitly downgrades it.
    this._clusterManager = null;
    this._expectedClusterSize = 1;
    this._httpReady = false;

    // PR-W3.4 — cluster-health cache. Default: optimistic healthy at
    // N=1 so single-node bootstrap keeps the existing 200 response.
    // Real values are filled in by `_refreshClusterHealthSnapshot()`
    // once attachClusterManager()/attachPeerRegister() have been called.
    this._peerRegister = null;
    this._clusterHealthSnapshot = {
      status: 'healthy',
      gossipPeers: 0,
      redisPeers: 0,
      redisReachable: false,
    };
    this._clusterHealthSweep = null;
    this._clusterHealthLastRefreshAt = 0;
    this._liveHeartbeatPeers = null;
    this._lastRemoteNodeAliveAt = 0;
  }

  generateNodeId(): string {
    const hostname = os.hostname();
    const pid = process.pid;
    const timestamp = Date.now();
    const random = crypto.randomBytes(4).toString('hex');
    return `${hostname}-${pid}-${timestamp}-${random}`;
  }

  getNodeInfo(): Record<string, any> {
    return {
      nodeId: this.nodeId,
      hostname: os.hostname(),
      pid: process.pid,
      startTime: new Date().toISOString(),
      version: process.env.npm_package_version || '1.0.0',
      port: process.env.PORT || 8080,
      // Network interfaces for direct node-to-node communication if needed
      networks: this.getNetworkInterfaces(),
    };
  }

  getNetworkInterfaces(): Array<{ interface: string; address: string; netmask: string }> {
    const interfaces = os.networkInterfaces();
    const addresses: Array<{ interface: string; address: string; netmask: string }> = [];

    Object.keys(interfaces).forEach((name) => {
      (interfaces[name] || []).forEach((iface) => {
        if (!iface.internal && iface.family === 'IPv4') {
          addresses.push({
            interface: name,
            address: iface.address,
            netmask: iface.netmask,
          });
        }
      });
    });

    return addresses;
  }

  /**
   * Register this node in the cluster
   */
  async registerNode(): Promise<boolean> {
    if (!this.redis) {
      this.logger.warn('Redis not available, running in standalone mode');
      return false;
    }

    try {
      // Store detailed node information - serialize complex objects to JSON strings
      const serializedNodeInfo: Record<string, string> = {};
      for (const [key, value] of Object.entries(this.nodeInfo)) {
        if (typeof value === 'object' && value !== null) {
          serializedNodeInfo[key] = JSON.stringify(value);
        } else {
          serializedNodeInfo[key] = String(value);
        }
      }
      await this.redis.hSet(this.keys.nodeInfo(this.nodeId), serializedNodeInfo);

      // Set initial heartbeat BEFORE joining the nodes set. EKS finding #7:
      // peers lazily reap set members whose heartbeat key is missing, so a
      // node that appeared in the set before its heartbeat existed could be
      // reaped mid-registration. Heartbeat-first closes that window.
      await this.updateHeartbeat();

      // Add node to the active nodes set
      await this.redis.sAdd(this.keys.nodes, this.nodeId);
      this.registeredOnce = true;

      // Start heartbeat interval
      this.startHeartbeat();

      this.logger.info('Node registered successfully', { nodeId: this.nodeId });
      return true;
    } catch (error: any) {
      this.logger.error('Failed to register node:', error);
      return false;
    }
  }

  // ─── PR-W1.5: readiness probe gate ─────────────────────────────────────────
  //
  // ALB target-group health checks consume `readinessProbeReady()` to decide
  // when this pod can start accepting WebSocket upgrades. Multi-node-safe:
  // when the cluster substrate is wired and the configured size is > 1, the
  // probe stays red until the cluster has actually joined gossip AND can see
  // at least one peer. Single-node mode (no clusterManager attached, OR
  // WSG_CLUSTER_SIZE=1) only requires the HTTP layer to be up.
  //
  // The three signals:
  //   • httpReady — flipped by `markHttpReady()` once the http.Server's
  //     `listening` event has fired. Stays false during bootstrap.
  //   • clusterJoined — clusterManager.state === 'joined'. The DC gossip
  //     state machine transitions JOINING → JOINED once the join handshake
  //     completes. When no clusterManager is attached (single-node legacy),
  //     we treat the gate as satisfied.
  //   • peerCount — when expectedClusterSize > 1, the probe requires at
  //     least one visible peer in clusterManager.getMembers() so the node
  //     doesn't go live before any peer is reachable for owner-routing
  //     fan-out.
  //
  // ALL THREE must hold for the probe to flip green.

  /**
   * Wire the distributed-core ClusterManager (from cluster-bootstrap's
   * result) plus the configured cluster size for the readiness probe gate.
   * Idempotent: safe to call multiple times; later calls overwrite.
   *
   * @param clusterManager — DC ClusterManager instance, or `null` to clear.
   * @param expectedSize   — `WSG_CLUSTER_SIZE` resolved value (≥1).
   */
  attachClusterManager(clusterManager: any, expectedSize: number = 1): void {
    this._clusterManager = clusterManager ?? null;
    const n = Number(expectedSize);
    this._expectedClusterSize = Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
    if (this.logger && this.logger.debug) {
      this.logger.debug('[readiness] cluster substrate attached', {
        nodeId: this.nodeId,
        expectedClusterSize: this._expectedClusterSize,
        clusterManagerWired: this._clusterManager !== null,
      });
    }
  }

  /**
   * Mark the HTTP layer as ready (called once the http.Server has emitted
   * `listening`). Until this is set, `readinessProbeReady()` returns false
   * even if the cluster has joined.
   */
  markHttpReady(ready: boolean = true): void {
    this._httpReady = Boolean(ready);
  }

  /**
   * PR-W3.4 — wire the {@link RedisPeerRegister} so the cluster-health
   * snapshot can cross-check gossip against the Redis-backed peer set.
   * Optional: in single-node mode or when peer-register is disabled
   * (no Redis), pass `null` and the cluster-health verdict will rely
   * solely on the gossip view + the Redis client's `ping` capability.
   * Idempotent.
   */
  attachPeerRegister(peerRegister: any): void {
    this._peerRegister = peerRegister || null;
    if (this.logger && this.logger.debug) {
      this.logger.debug('[cluster-health] peer-register attached', {
        nodeId: this.nodeId,
        wired: this._peerRegister !== null,
      });
    }
  }

  /**
   * PR-W3.4 — start the periodic refresh sweep that keeps the
   * cluster-health snapshot warm. /ready and /health read the cached
   * snapshot synchronously so neither probe ever blocks on Redis I/O.
   *
   * Idempotent: a second call replaces an in-flight sweep.
   */
  startClusterHealthSweep(): void {
    if (this._clusterHealthSweep) {
      void this._clusterHealthSweep.stop();
      this._clusterHealthSweep = null;
    }
    this._clusterHealthSweep = new PeriodicSweep({
      intervalMs: CLUSTER_HEALTH_REFRESH_MS,
      fn: () => this._refreshClusterHealthSnapshot(),
      runOnStart: true,
      onError: (err: unknown) => {
        if (this.logger && this.logger.warn) {
          this.logger.warn('[cluster-health] refresh threw', { err });
        }
      },
    });
    this._clusterHealthSweep.start();
  }

  /**
   * PR-W3.4 — refresh the cached cluster-health snapshot.
   *
   * Reads three independent signals:
   *   1. gossip peer count from the DC ClusterManager
   *   2. Redis reachability via a cheap PING (best-effort)
   *   3. Redis-register peer count via `peerRegister.listPeers()`
   *
   * Combines them via `clusterHealth()` and emits the split-brain
   * counter exactly once per refresh if the verdict is `partitioned`.
   *
   * Fail-soft: errors on any one signal leave that signal at a
   * conservative default (0 peers / not reachable) so a Redis blip
   * surfaces as 'degraded' rather than crashing the sweep.
   */
  async _refreshClusterHealthSnapshot(): Promise<void> {
    // gossip peer count — self excluded
    let gossipPeers = 0;
    if (this._clusterManager) {
      try {
        let peers: any[] = [];
        // distributed-core's ClusterManager exposes membership via
        // `getMembership(): Map<id, MembershipEntry>` (and `getAliveMembers():
        // MembershipEntry[]` / `getMemberCount(): number`). It has NO
        // `getMembers()` method and NO `members` array property — probing for
        // those (the prior implementation) silently left `peers = []`, so
        // gossipPeers was pinned at 0 on EVERY refresh regardless of the real
        // gossip view. That manufactured a permanent `gossipPeers: 0,
        // redisPeers: N` split-brain alarm even when DC membership was healthy.
        // Read the real DC surface first; keep the legacy probes last so test
        // doubles that stub `getMembers`/`members` still work.
        // NOTE on self-exclusion: NodeManager.nodeId is the gateway's
        // pod-scoped id (generateNodeId()), which does NOT match the DC
        // cluster's node id (sourced from the identity-file hash). Filtering DC
        // membership by `id !== this.nodeId` therefore can't reliably drop self.
        // DC's membership map ALWAYS contains the local node, so the correct,
        // id-scheme-independent peer count is `size - 1`.
        let selfInclusive = true;
        // Prefer getAliveMembers(): getMembership() is the FULL map including
        // dead/suspect entries, so counting its size accumulates ghosts —
        // every departed pod inflates gossipPeers forever (reproduced
        // 2026-08-20 on the colima 3-replica shape: one pod kill left the
        // survivors at gossipPeers 3, then 5 after churn, against 2 live
        // peers). Alive-only is what the health gauge means.
        if (typeof this._clusterManager.getAliveMembers === 'function') {
          peers = this._clusterManager.getAliveMembers() || [];
        } else if (typeof this._clusterManager.getMembership === 'function') {
          const m = this._clusterManager.getMembership();
          peers = m instanceof Map ? Array.from(m.values()) : Array.isArray(m) ? m : [];
        } else if (typeof this._clusterManager.getMembers === 'function') {
          peers = this._clusterManager.getMembers() || [];
          selfInclusive = false; // legacy test doubles return peers-only lists
        } else if (Array.isArray(this._clusterManager.members)) {
          peers = this._clusterManager.members;
          selfInclusive = false;
        }
        if (selfInclusive) {
          // Exclude exactly one self entry from the DC membership snapshot.
          gossipPeers = Math.max(0, peers.length - 1);
        } else {
          gossipPeers = peers.filter((m: any) => {
            const id = m && (m.id || m.nodeId);
            return id && id !== this.nodeId;
          }).length;
        }
      } catch (_err) {
        gossipPeers = 0;
      }
    }

    // Redis PING — best-effort cheap reachability check. Many of our
    // sites use redisConnected as a bool flag too, but a fresh ping
    // tells us if the connection is actually alive at this moment.
    let redisReachable = false;
    if (this.redis) {
      try {
        if (typeof this.redis.ping === 'function') {
          const res = await this.redis.ping();
          redisReachable = res === 'PONG' || res === true || typeof res === 'string';
        } else {
          // No ping method — fall back to a SET-membership read on our
          // own key as a liveness proxy.
          await this.redis.sCard(this.keys.nodes);
          redisReachable = true;
        }
      } catch (_err) {
        redisReachable = false;
      }
    }

    // Redis-register peer count — self excluded. When register is not
    // wired (single-node / no Redis), we leave it at 0 and N=1
    // collapses to trivially healthy anyway.
    let redisPeers = 0;
    if (this._peerRegister && typeof this._peerRegister.listPeers === 'function') {
      try {
        const peers = await this._peerRegister.listPeers();
        if (Array.isArray(peers)) {
          redisPeers = peers.filter((p: any) => {
            const id = p && (p.nodeId || p.id);
            return id && id !== this.nodeId;
          }).length;
        }
      } catch (_err) {
        redisPeers = 0;
      }
    }

    const snapshot = clusterHealth({
      gossipPeers,
      redisPeers,
      redisReachable,
      expectedClusterSize: this._expectedClusterSize,
    });

    this._clusterHealthSnapshot = snapshot;
    this._clusterHealthLastRefreshAt = Date.now();

    // Emit split-brain metric once per refresh tick when partitioned.
    // The sweep interval bounds increment rate — see metrics.ts.
    if (snapshot.status === 'partitioned') {
      emitSplitBrainMetric(snapshot);
      if (this.logger && this.logger.warn) {
        this.logger.warn('[cluster-health] split-brain detected', {
          nodeId: this.nodeId,
          from: snapshot.from,
          gossipPeers: snapshot.gossipPeers,
          redisPeers: snapshot.redisPeers,
          redisReachable: snapshot.redisReachable,
        });
      }
    }
  }

  /**
   * Returns the cached cluster-health snapshot. O(1) — safe to call
   * from /ready and /health handlers. The snapshot is refreshed by
   * `startClusterHealthSweep()`.
   */
  getClusterHealth(): ClusterHealthSnapshot {
    return this._clusterHealthSnapshot;
  }

  /**
   * Returns true iff HTTP is up AND (no clusterManager attached OR
   * clusterManager.state === 'joined') AND (single-node OR peer count ≥ 1).
   *
   * The probe is intentionally conservative — when any signal is missing or
   * a peer-lookup call throws, the probe returns false so the ALB keeps the
   * pod out of rotation.
   *
   * F20 — the 'partitioned' gate and the peer-count gate below both allow a
   * formation-grace exemption (see `inFormationGrace`/`DEFAULT_FORMATION_GRACE_MS`
   * in cluster-health.ts): a freshly-booted pod legitimately sees 0 peers and a
   * 'partitioned' cluster-health snapshot before gossip has had time to
   * converge, and without this exemption THIS endpoint (unlike /health's
   * `readinessVerdict`, which already special-cases grace) would 503 forever
   * during a rolling deploy — the exact deadlock `readinessVerdict` was
   * written to fix, just never applied here.
   */
  readinessProbeReady(): boolean {
    if (!this._httpReady) return false;

    const inGrace = inFormationGrace(process.uptime() * 1000, formationGraceMs());

    // PR-W3.4 — split-brain gate. When the combined cluster-health
    // verdict is 'partitioned', the two substrates (gossip + Redis
    // register) disagree on liveness — pull this pod out of rotation.
    // 'degraded' (Redis unreachable but gossip OK) is still serveable,
    // so we keep returning ready=true and let /health surface the
    // degradation signal to operators. F20: skip this gate during the
    // formation grace window — a forming pod hasn't converged gossip yet
    // and 'partitioned' there is expected, not a real split-brain.
    if (this._clusterHealthSnapshot.status === 'partitioned' && !inGrace) return false;

    // Single-node legacy / Redis-only: no cluster substrate wired. The
    // existing registerNode() heartbeat is the source of truth; once HTTP
    // is up we're ready.
    if (!this._clusterManager) return true;

    let state: string | undefined;
    try {
      state = typeof this._clusterManager.state === 'function'
        ? this._clusterManager.state()
        : this._clusterManager.state;
    } catch (_err) {
      return false;
    }
    // At N=1 the Cluster facade doesn't surface a `.state` accessor — the
    // single-node path skips the join state machine. Treat undefined state
    // as ready here. At N>1 we still require the createCluster path's
    // ClusterManager to report 'joined' so we don't admit traffic before
    // gossip is up.
    if (this._expectedClusterSize > 1 && state !== 'joined') return false;
    if (this._expectedClusterSize <= 1 && state !== undefined && state !== 'joined') {
      return false;
    }

    if (this._expectedClusterSize > 1) {
      // F20: distributed-core's ClusterManager exposes membership via
      // `getMembership(): Map<id, MembershipEntry>` / `getAliveMembers():
      // MembershipEntry[]` — NOT `getMembers()`/`.members`. Those don't exist
      // on the real class, so this always saw `peers = []` and 503'd forever
      // once WSG_EXPECTED_CLUSTER_SIZE > 1. Mirrors the working pattern in
      // `_refreshClusterHealthSnapshot()` above: prefer the real DC surface,
      // fall back to the legacy probes last for test doubles that stub them.
      let peers: any[] = [];
      let selfInclusive = true;
      try {
        if (typeof this._clusterManager.getAliveMembers === 'function') {
          peers = this._clusterManager.getAliveMembers() || [];
        } else if (typeof this._clusterManager.getMembership === 'function') {
          const m = this._clusterManager.getMembership();
          peers = m instanceof Map ? Array.from(m.values()) : Array.isArray(m) ? m : [];
        } else if (typeof this._clusterManager.getMembers === 'function') {
          peers = this._clusterManager.getMembers() || [];
          selfInclusive = false; // legacy test doubles return peers-only lists
        } else if (Array.isArray(this._clusterManager.members)) {
          peers = this._clusterManager.members;
          selfInclusive = false;
        }
      } catch (_err) {
        if (!inGrace) return false;
        peers = [];
      }
      // Filter out self if the member list includes us. At least one
      // OTHER peer must be visible — unless still in the formation grace
      // window, where 0 peers is expected while gossip converges.
      const otherPeerCount = selfInclusive
        ? Math.max(0, peers.length - 1)
        : peers.filter((m: any) => {
            const id = m && (m.id || m.nodeId);
            return id && id !== this.nodeId;
          }).length;
      if (otherPeerCount < 1 && !inGrace) return false;
    }

    return true;
  }

  /**
   * Start sending periodic heartbeat signals
   */
  startHeartbeat(): void {
    if (this.heartbeatSweep) {
      void this.heartbeatSweep.stop();
      this.heartbeatSweep = null;
    }

    this.heartbeatSweep = new PeriodicSweep({
      intervalMs: HEARTBEAT_INTERVAL_MS,
      fn: async () => {
        await this.updateHeartbeat();
        await this.reassertRegistration();
        this._updateClusterMemberGauge();
      },
      onError: (err) => this.logger?.error('Heartbeat error', err),
    });
    this.heartbeatSweep.start();
  }

  /**
   * Gateway processes known to share this Redis, this one included: peers
   * whose heartbeat was alive at the last heartbeat tick. 1 without Redis.
   */
  liveNodeCount(): number {
    return 1 + (this._liveHeartbeatPeers || 0);
  }

  /**
   * Best-effort: read the cluster member count and surface it via the
   * shadow prom gauge. EKS finding #7: only LIVE nodes (heartbeat key
   * present) are counted — crash-exited nodes leak `websocket:nodes`
   * entries forever (observed: 29 entries for 3 live pods on sfu-dev),
   * which made this gauge and the observability nodes page lie.
   */
  async _updateClusterMemberGauge(): Promise<void> {
    try {
      if (!this.redis) {
        recordClusterMemberCount(1);
        return;
      }
      const nodeIds = await this.redis.sMembers(this.keys.nodes);
      const live = await this._filterLiveNodes(Array.isArray(nodeIds) ? nodeIds : []);
      recordClusterMemberCount(live.length);
      this._liveHeartbeatPeers = live.filter((id) => id !== this.nodeId).length;
      if (this._liveHeartbeatPeers > 0) this._lastRemoteNodeAliveAt = Date.now();
    } catch (error: any) {
      // Don't escalate — heartbeat catches everything else.
    }
  }

  // ─── EKS finding #7: lazy ghost reaping ────────────────────────────────────
  //
  // `websocket:nodes` is only sRem'd on graceful shutdown; a crash exit
  // (SIGKILL, OOM, spot reclaim) leaks the entry forever. Every member,
  // however, maintains a TTL'd heartbeat hash at
  // `websocket:node:<id>:heartbeat` (HEARTBEAT_EXPIRE_SEC). A set member
  // with no heartbeat key is therefore dead — filter it out of reads AND
  // opportunistically delete it plus its per-node companion keys. No
  // sweeper, no leadership: every reader reaps lazily, and concurrent
  // reaps are idempotent (SREM/DEL of already-gone keys are no-ops).

  /**
   * Partition raw `websocket:nodes` members into live and dead by heartbeat
   * presence; fire-and-forget reap of the dead ones. Returns live members.
   *
   * Fail-open: if the heartbeat EXISTS check itself errors, the node is
   * treated as live — a Redis blip must never trigger mass reaping. Self is
   * always treated as live: our own heartbeat sweep rewrites the key on the
   * next tick, and self-reaping during a heartbeat gap would fight it.
   */
  async _filterLiveNodes(nodeIds: string[]): Promise<string[]> {
    if (!this.redis || nodeIds.length === 0) return nodeIds;

    const live: string[] = [];
    const dead: string[] = [];
    await Promise.all(nodeIds.map(async (nodeId) => {
      if (nodeId === this.nodeId) {
        live.push(nodeId);
        return;
      }
      let alive = true;
      try {
        const exists = await this.redis.exists(this.keys.nodeHeartbeat(nodeId));
        alive = Number(exists) > 0;
      } catch (_err) {
        alive = true; // fail open on read error
      }
      (alive ? live : dead).push(nodeId);
    }));

    for (const nodeId of dead) {
      // Best-effort, deliberately not awaited by callers' hot path beyond
      // this method — but awaited here so unit tests can observe the reap
      // deterministically. Errors are swallowed inside _reapDeadNode.
      await this._reapDeadNode(nodeId);
    }
    return live;
  }

  /**
   * Remove a dead node from `websocket:nodes`, delete the keys namespaced to
   * that nodeId (info/clients/channels/heartbeat — the same set graceful
   * shutdown deletes for self), take it out of the node set of every channel
   * it served, and release the keys of clients it still holds. A client that
   * has since resumed on another node keeps its keys.
   */
  async _reapDeadNode(nodeId: string): Promise<void> {
    if (!this.redis || !nodeId || nodeId === this.nodeId) return;
    try {
      // NFR #96: the dead node's clients never unregistered, so their
      // per-client keys (node map, metadata, channel set, user index) would
      // outlive it forever — 300 stale keys after one day's pod swaps. Reap
      // them with the node, from its client set, before that set goes.
      let reapedClients = 0;
      try {
        const clients: string[] = await this.redis.sMembers(this.keys.nodeClients(nodeId));
        for (const clientId of clients) {
          const metadata: Record<string, string> | null = await this.redis.hGetAll(`websocket:client:${clientId}:metadata`).catch(() => null);
          const userId = userIdOfMetadata(metadata);
          if (userId) await this._releaseUserClient(userId, clientId, nodeId);
          if (await this._releaseClientKeys(clientId, nodeId, true)) reapedClients += 1;
        }
      } catch (clientError: any) {
        this.logger.debug?.('Ghost-node client reap incomplete', { nodeId, errorMessage: clientError && clientError.message });
      }
      // Before `nodeChannels` goes: it is the only list of the channel sets
      // that still name the dead node.
      try {
        for (const channel of (await this.redis.sMembers(this.keys.nodeChannels(nodeId))) ?? []) {
          await this.redis.sRem(this.keys.channelNodes(channel), nodeId);
          this.invalidateChannelNodesCache(channel);
        }
      } catch (channelError: any) {
        this.logger.debug?.('Ghost-node channel reap incomplete', { nodeId, errorMessage: channelError && channelError.message });
      }
      await this.redis.sRem(this.keys.nodes, nodeId);
      await this.redis.del(this.keys.nodeInfo(nodeId));
      await this.redis.del(this.keys.nodeClients(nodeId));
      await this.redis.del(this.keys.nodeChannels(nodeId));
      await this.redis.del(this.keys.nodeHeartbeat(nodeId));
      this.logger.info('Reaped ghost cluster node (heartbeat missing)', { nodeId, reapedClients });
    } catch (error: any) {
      this.logger.debug?.('Ghost-node reap failed (will retry on next read)', {
        nodeId,
        errorMessage: error && error.message,
      });
    }
  }

  /**
   * NFR #88 (loop 13). The node registry, client→node map, channel→nodes
   * sets and user→client index are written once, at registration/subscribe,
   * with no TTL — only the heartbeat key was ever re-written. A Redis restart
   * (no persistence) therefore left `websocket:nodes` empty and every
   * `websocket:channel:*:nodes` set gone for good: peers could not see this
   * node and cross-node routing fell back to "local only" (measured: after
   * the 11:54:33Z restart the DB held 1 key — the heartbeat). Each heartbeat
   * now re-adds this node to the set (idempotent); when that add reports the
   * member was missing, Redis lost our state and everything this node holds
   * locally is written back. Returns how many entries were re-created.
   */
  async reassertRegistration(): Promise<number> {
    if (!this.redis || !this.registeredOnce) return 0;
    const added = await this.redis.sAdd(this.keys.nodes, this.nodeId);
    if (added !== 1) return 0;
    let restored = 0;
    const serializedNodeInfo: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.nodeInfo)) {
      serializedNodeInfo[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
    }
    await this.redis.hSet(this.keys.nodeInfo(this.nodeId), serializedNodeInfo);
    for (const [clientId, metadata] of this.localClients) {
      await this.redis.set(this.keys.clientNode(clientId), this.nodeId);
      await this.redis.sAdd(this.keys.nodeClients(this.nodeId), clientId);
      if (Object.keys(metadata).length > 0) await this.redis.hSet(`websocket:client:${clientId}:metadata`, metadata);
      restored += 1;
    }
    for (const [clientId, userId] of this.localUserOf) {
      await this.redis.hSet(this.keys.userClients(userId), clientId, this.nodeId);
    }
    for (const [channel, clients] of this.channelToClients) {
      if (clients.size === 0) continue;
      await this.redis.sAdd(this.keys.channelNodes(channel), this.nodeId);
      await this.redis.sAdd(this.keys.nodeChannels(this.nodeId), channel);
      for (const clientId of clients) await this.redis.sAdd(`websocket:client:${clientId}:channels`, channel);
      restored += 1;
    }
    this.channelNodesCache.clear();
    this.logger.warn('Node registry re-created: Redis had lost it', {
      nodeId: this.nodeId,
      clients: this.localClients.size,
      users: this.localUserOf.size,
      channels: this.channelToClients.size,
    });
    return restored;
  }

  async updateHeartbeat(): Promise<void> {
    if (!this.redis) return;

    const heartbeatData = {
      timestamp: new Date().toISOString(),
      uptime: String(process.uptime()),
      memoryUsage: JSON.stringify(process.memoryUsage()),
      connectionCount: String(await this.getConnectionCount()),
    };

    await this.redis.hSet(this.keys.nodeHeartbeat(this.nodeId), heartbeatData);
    await this.redis.expire(this.keys.nodeHeartbeat(this.nodeId), HEARTBEAT_EXPIRE_SEC);
  }

  /**
   * Register a client connection to this node
   */
  async registerClient(clientId: string, metadata: Record<string, any> = {}): Promise<void> {
    if (!this.redis) return;
    const serializedLocal: Record<string, string> = {};
    for (const [key, value] of Object.entries(metadata)) {
      serializedLocal[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
    }
    this.localClients.set(clientId, serializedLocal);

    try {
      // Map client to this node
      await this.redis.set(this.keys.clientNode(clientId), this.nodeId);

      // Add client to this node's client set
      await this.redis.sAdd(this.keys.nodeClients(this.nodeId), clientId);

      // Store client metadata if provided
      if (Object.keys(metadata).length > 0) {
        const serializedMetadata: Record<string, string> = {};
        for (const [key, value] of Object.entries(metadata)) {
          if (typeof value === 'object' && value !== null) {
            serializedMetadata[key] = JSON.stringify(value);
          } else {
            serializedMetadata[key] = String(value);
          }
        }
        await this.redis.hSet(`websocket:client:${clientId}:metadata`, serializedMetadata);
      }

      this.logger.debug('Client registered to node', { clientId, nodeId: this.nodeId });
    } catch (error: any) {
      this.logger.error('Failed to register client', { clientId, errorMessage: error && error.message });
    }
  }

  /**
   * Unregister a client connection from this node.
   *
   * A resume may have moved the clientId to another node while this one still
   * held the old socket. The per-client keys are deleted only when they do not
   * name another node; returns false when another node holds the client.
   */
  async unregisterClient(clientId: string): Promise<boolean> {
    this.localClients.delete(clientId);
    this.localUserOf.delete(clientId);
    if (!this.redis) return true;

    try {
      const released = await this._releaseClientKeys(clientId, this.nodeId);
      await this.redis.sRem(this.keys.nodeClients(this.nodeId), clientId);
      this.logger.debug('Client unregistered from node', { clientId, nodeId: this.nodeId, released });
      return released;
    } catch (error: any) {
      this.logger.error('Failed to unregister client', { clientId, errorMessage: error && error.message });
      return true;
    }
  }

  /**
   * Whether the shared registry says another node holds this client now.
   * False without Redis, on a missing key and on a read error, so a Redis
   * problem never leaves a real disconnect without its teardown.
   */
  async isClientHeldElsewhere(clientId: string): Promise<boolean> {
    if (!this.redis || typeof this.redis.get !== 'function') return false;
    try {
      const holder = await this.redis.get(this.keys.clientNode(clientId));
      return typeof holder === 'string' && holder.length > 0 && holder !== this.nodeId;
    } catch (_err) {
      return false;
    }
  }

  /** Delete a client's shared keys unless they name a node other than `nodeId`. */
  private async _releaseClientKeys(clientId: string, nodeId: string, withChannels = false): Promise<boolean> {
    const keys = [this.keys.clientNode(clientId), `websocket:client:${clientId}:metadata`];
    if (withChannels) keys.push(`websocket:client:${clientId}:channels`);
    if (typeof this.redis.eval === 'function') {
      return Number(await this.redis.eval(RELEASE_CLIENT_LUA, { keys, arguments: [nodeId] })) === 1;
    }
    // Only in-memory stand-ins have no scripting, and those are one process.
    const holder = typeof this.redis.get === 'function' ? await this.redis.get(keys[0]) : null;
    if (typeof holder === 'string' && holder !== nodeId) return false;
    for (const key of keys) await this.redis.del(key);
    return true;
  }

  /** Remove a user→client entry unless it names a node other than `nodeId`. */
  private async _releaseUserClient(userId: string, clientId: string, nodeId: string): Promise<void> {
    const key = this.keys.userClients(userId);
    if (typeof this.redis.eval === 'function') {
      await this.redis.eval(RELEASE_USER_CLIENT_LUA, { keys: [key], arguments: [clientId, nodeId] });
      return;
    }
    const holder = typeof this.redis.hGet === 'function' ? await this.redis.hGet(key, clientId) : null;
    if (typeof holder === 'string' && holder !== nodeId) return;
    await this.redis.hDel(key, clientId);
  }

  /**
   * Cross-node userId → clientId index — write side.
   *
   * Adds `clientId → nodeId` to the per-user hash so any node can resolve
   * the set of connected clients for a given userId. Called by
   * MessageRouter.registerLocalClient after authentication has populated
   * `metadata.userContext.userId`. Idempotent — repeated calls overwrite
   * the same field.
   *
   * Standalone mode (no Redis): no-op; the local in-memory scan in
   * MessageRouter.getClientsByUserId still works for the single-pod path.
   */
  async addUserClient(userId: string, clientId: string): Promise<void> {
    if (!this.redis) return;
    if (typeof userId !== 'string' || userId.length === 0) return;
    if (typeof clientId !== 'string' || clientId.length === 0) return;
    this.localUserOf.set(clientId, userId);
    try {
      await this.redis.hSet(this.keys.userClients(userId), clientId, this.nodeId);
      this.logger.debug('Added user→client mapping', { userId, clientId, nodeId: this.nodeId });
    } catch (error: any) {
      this.logger.error('Failed to add user→client mapping', {
        userId,
        clientId,
        errorMessage: error && error.message,
      });
    }
  }

  /**
   * Cross-node userId → clientId index — remove side.
   *
   * Removes `clientId` from the per-user hash. Called on disconnect.
   * Safe to call when the entry no longer exists, and leaves an entry that
   * names another node (the client resumed there).
   */
  async removeUserClient(userId: string, clientId: string): Promise<void> {
    if (!this.redis) return;
    if (typeof userId !== 'string' || userId.length === 0) return;
    if (typeof clientId !== 'string' || clientId.length === 0) return;
    if (this.localUserOf.get(clientId) === userId) this.localUserOf.delete(clientId);
    try {
      await this._releaseUserClient(userId, clientId, this.nodeId);
      this.logger.debug('Removed user→client mapping', { userId, clientId, nodeId: this.nodeId });
    } catch (error: any) {
      this.logger.error('Failed to remove user→client mapping', {
        userId,
        clientId,
        errorMessage: error && error.message,
      });
    }
  }

  /**
   * Cross-node userId → clientId index — read side.
   *
   * Returns every `{ userId, clientId, nodeId }` triple currently
   * registered for any of `userIds`. Includes entries from this node
   * and all peer nodes. Standalone mode returns an empty array (callers
   * fall back to the local in-memory scan).
   *
   * The downstream `MessageRouter.sendToClient(clientId, ...)` already
   * routes cross-node via the per-node `websocket:direct:<nodeId>`
   * Redis pub/sub channel (see message-router.ts:973–1020), so we do
   * NOT need a new inbox channel — the cross-replica routing falls
   * out of returning a clientId whose nodeId is not ours.
   */
  async getClientsForUsers(
    userIds: string[],
  ): Promise<Array<{ userId: string; clientId: string; nodeId: string }>> {
    if (!this.redis) return [];
    if (!Array.isArray(userIds) || userIds.length === 0) return [];
    const out: Array<{ userId: string; clientId: string; nodeId: string }> = [];
    // EKS finding #7 companion (2026-08-21): entries whose owning node is
    // DEAD (pod replaced without graceful shutdown — image rebuilds,
    // OOMs) leaked forever and inflated delivery plans with ghost
    // recipients ("delivered" into the void while real clients missed
    // the cap on planned sends). Same lazy-reap contract as
    // _filterLiveNodes: heartbeat-missing ⇒ drop the entry + hDel it;
    // fail OPEN on heartbeat read errors. Per-call memo keeps this to
    // one EXISTS per distinct nodeId.
    const aliveByNode = new Map<string, boolean>();
    const isNodeAlive = async (nodeId: string): Promise<boolean> => {
      if (nodeId === this.nodeId) return true;
      const cached = aliveByNode.get(nodeId);
      if (cached !== undefined) return cached;
      let alive = true;
      try {
        const exists = await this.redis.exists(this.keys.nodeHeartbeat(nodeId));
        alive = Number(exists) > 0;
      } catch (_err) {
        alive = true; // fail open — a Redis blip must never mass-drop
      }
      aliveByNode.set(nodeId, alive);
      if (alive) this._lastRemoteNodeAliveAt = Date.now();
      return alive;
    };
    for (const userId of userIds) {
      if (typeof userId !== 'string' || userId.length === 0) continue;
      try {
        const entries: Record<string, string> = await this.redis.hGetAll(
          this.keys.userClients(userId),
        );
        if (!entries) continue;
        for (const [clientId, nodeId] of Object.entries(entries)) {
          if (typeof clientId !== 'string' || typeof nodeId !== 'string') continue;
          if (!(await isNodeAlive(nodeId))) {
            // Ghost entry from a dead pod — reap, don't return.
            try {
              await this._releaseUserClient(userId, clientId, nodeId);
              this.logger.info('Reaped ghost user→client entry (owning node dead)', {
                userId, clientId, nodeId,
              });
            } catch (_err) { /* retried on next read */ }
            continue;
          }
          out.push({ userId, clientId, nodeId });
        }
      } catch (error: any) {
        this.logger.error('Failed to read user→client mapping', {
          userId,
          errorMessage: error && error.message,
        });
      }
    }
    return out;
  }

  /**
   * Subscribe a client to a channel and track which nodes serve this channel
   */
  async subscribeClientToChannel(clientId: string, channel: string): Promise<void> {
    // Update local reverse index regardless of Redis availability
    if (!this.channelToClients.has(channel)) {
      this.channelToClients.set(channel, new Set());
    }
    this.channelToClients.get(channel)!.add(clientId);

    if (!this.redis) return;

    try {
      // Add this node to the channel's node set
      await this.redis.sAdd(this.keys.channelNodes(channel), this.nodeId);

      // Add channel to this node's channel set
      await this.redis.sAdd(this.keys.nodeChannels(this.nodeId), channel);

      // Store client's channel subscription
      await this.redis.sAdd(`websocket:client:${clientId}:channels`, channel);

      // Invalidate local cache since this node's channel membership changed
      this.invalidateChannelNodesCache(channel);

      this.logger.debug('Client subscribed to channel on node', { clientId, channel, nodeId: this.nodeId });
    } catch (error: any) {
      this.logger.error('Failed to subscribe client to channel', { clientId, channel, errorMessage: error && error.message });
    }
  }

  /**
   * Unsubscribe a client from a channel. `keepClientRecord` leaves the
   * client's own shared channel set alone: it belongs to the node the client
   * resumed on, and only this node's membership goes.
   */
  async unsubscribeClientFromChannel(
    clientId: string,
    channel: string,
    opts: { keepClientRecord?: boolean } = {},
  ): Promise<void> {
    // Update local reverse index regardless of Redis availability
    const clientsInChannel = this.channelToClients.get(channel);
    if (clientsInChannel) {
      clientsInChannel.delete(clientId);
      if (clientsInChannel.size === 0) {
        this.channelToClients.delete(channel);
      }
    }

    if (!this.redis) return;

    try {
      const hasChannelClients = this.channelToClients.has(channel);

      if (!hasChannelClients) {
        // No local clients left for this channel — batch all Redis cleanup into a pipeline
        const pipeline = this.redis.multi();
        if (!opts.keepClientRecord) pipeline.sRem(`websocket:client:${clientId}:channels`, channel);
        pipeline.sRem(this.keys.channelNodes(channel), this.nodeId);
        pipeline.sRem(this.keys.nodeChannels(this.nodeId), channel);
        await pipeline.exec();
      } else if (!opts.keepClientRecord) {
        // Other local clients still use this channel — only remove the client's subscription
        await this.redis.sRem(`websocket:client:${clientId}:channels`, channel);
      }

      // Invalidate local cache since this node's channel membership may have changed
      this.invalidateChannelNodesCache(channel);

      this.logger.debug('Client unsubscribed from channel', { clientId, channel });
    } catch (error: any) {
      this.logger.error('Failed to unsubscribe client from channel', { clientId, channel, errorMessage: error && error.message });
    }
  }

  /**
   * Get all nodes that have clients subscribed to a specific channel.
   */
  async getNodesForChannel(channel: string): Promise<string[]> {
    if (!this.redis) return [this.nodeId];

    // Check local cache first
    const cached = this.channelNodesCache.get(channel);
    if (cached && Date.now() < cached.expiry) {
      return cached.nodes;
    }

    try {
      const nodes = await this.redis.sMembers(this.keys.channelNodes(channel));
      const result = nodes.length > 0 ? nodes : [this.nodeId];

      // Cache the result
      this.channelNodesCache.set(channel, {
        nodes: result,
        expiry: Date.now() + this.CHANNEL_NODES_CACHE_TTL_MS,
      });

      return result;
    } catch (error: any) {
      this.logger.error('Failed to get nodes for channel', { channel, errorMessage: error && error.message });
      return [this.nodeId];
    }
  }

  /**
   * Invalidate the local channel-nodes cache for a specific channel.
   */
  invalidateChannelNodesCache(channel: string): void {
    this.channelNodesCache.delete(channel);
  }

  /**
   * Get the Set of local client IDs subscribed to a channel.
   * Returns a DEFENSIVE COPY of the live Set.
   */
  getClientsForChannel(channel: string): Set<string> {
    return new Set(this.channelToClients.get(channel) || []);
  }

  /**
   * Remove a client from ALL channels in the reverse index.
   */
  removeClientFromAllChannels(clientId: string): void {
    for (const [channel, clients] of this.channelToClients) {
      clients.delete(clientId);
      if (clients.size === 0) {
        this.channelToClients.delete(channel);
      }
    }
  }

  /**
   * Get all clients connected to this node
   */
  async getNodeClients(): Promise<string[]> {
    if (!this.redis) return [];

    try {
      return await this.redis.sMembers(this.keys.nodeClients(this.nodeId));
    } catch (error: any) {
      this.logger.error('Failed to get node clients:', error);
      return [];
    }
  }

  /**
   * Get the node that serves a specific client
   */
  async getClientNode(clientId: string): Promise<string | null> {
    if (!this.redis) return this.nodeId;

    try {
      const nodeId = await this.redis.get(this.keys.clientNode(clientId));
      return nodeId || null;
    } catch (error: any) {
      this.logger.error('Failed to get node for client', { clientId, errorMessage: error && error.message });
      return null;
    }
  }

  /**
   * Get connection count for this node
   */
  async getConnectionCount(): Promise<number> {
    if (!this.redis) return 0;

    try {
      return await this.redis.sCard(this.keys.nodeClients(this.nodeId));
    } catch (error: any) {
      return 0;
    }
  }

  /**
   * Get information about all active nodes
   */
  async getClusterInfo(): Promise<{ nodes: any[]; totalNodes: number; totalConnections: number }> {
    if (!this.redis) {
      return {
        nodes: [{ ...this.nodeInfo, connectionCount: 0 }],
        totalNodes: 1,
        totalConnections: 0,
      };
    }

    try {
      const rawNodeIds = await this.redis.sMembers(this.keys.nodes);
      // EKS finding #7: skip + lazily reap ghost members (crash exits never
      // sRem themselves) so stats stop paying O(dead) Redis calls and the
      // nodes page reports only live nodes.
      const nodeIds = await this._filterLiveNodes(Array.isArray(rawNodeIds) ? rawNodeIds : []);
      const nodes: any[] = [];
      let totalConnections = 0;

      for (const nodeId of nodeIds) {
        const nodeInfo = await this.redis.hGetAll(this.keys.nodeInfo(nodeId));
        const heartbeat = await this.redis.hGetAll(this.keys.nodeHeartbeat(nodeId));
        const connectionCount = parseInt(heartbeat.connectionCount || '0', 10);

        totalConnections += connectionCount;

        // Deserialize JSON fields from nodeInfo
        const deserializedNodeInfo: Record<string, any> = { ...nodeInfo };
        if (nodeInfo.networks && typeof nodeInfo.networks === 'string') {
          try {
            deserializedNodeInfo.networks = JSON.parse(nodeInfo.networks);
          } catch (e: any) {
            this.logger.warn('Failed to parse networks for node', { nodeId, errorMessage: e && e.message });
            deserializedNodeInfo.networks = [];
          }
        }

        nodes.push({
          ...deserializedNodeInfo,
          connectionCount,
          lastHeartbeat: heartbeat.timestamp,
          uptime: parseFloat(heartbeat.uptime || '0'),
          memoryUsage: heartbeat.memoryUsage ? JSON.parse(heartbeat.memoryUsage) : null,
        });
      }

      return {
        nodes,
        totalNodes: nodes.length,
        totalConnections,
      };
    } catch (error: any) {
      this.logger.error('Failed to get cluster info:', error);
      return {
        nodes: [],
        totalNodes: 0,
        totalConnections: 0,
      };
    }
  }

  /**
   * Gracefully shutdown this node
   */
  async shutdown(): Promise<void> {
    this.logger.info('Shutting down node', { nodeId: this.nodeId });

    // Stop heartbeat
    this.registeredOnce = false;
    await this.heartbeatSweep?.stop();
    this.heartbeatSweep = null;

    // PR-W3.4 — stop the cluster-health refresh sweep too
    if (this._clusterHealthSweep) {
      await this._clusterHealthSweep.stop();
      this._clusterHealthSweep = null;
    }

    if (this.redis) {
      try {
        // Get all clients connected to this node
        const clients = await this.redis.sMembers(this.keys.nodeClients(this.nodeId));

        // Clean up all client mappings
        for (const clientId of clients) {
          const userId = this.localUserOf.get(clientId);
          if (userId) await this.removeUserClient(userId, clientId);
          await this.unregisterClient(clientId);
        }

        // Get all channels this node was serving
        const channels = await this.redis.sMembers(this.keys.nodeChannels(this.nodeId));

        // Remove this node from all channel mappings
        for (const channel of channels) {
          await this.redis.sRem(this.keys.channelNodes(channel), this.nodeId);
        }

        // Clean up node data
        await this.redis.del(this.keys.nodeInfo(this.nodeId));
        await this.redis.del(this.keys.nodeClients(this.nodeId));
        await this.redis.del(this.keys.nodeChannels(this.nodeId));
        await this.redis.del(this.keys.nodeHeartbeat(this.nodeId));

        // Remove node from active nodes set
        await this.redis.sRem(this.keys.nodes, this.nodeId);

        // Clear local caches
        this.channelNodesCache.clear();
        this.channelToClients.clear();

        this.logger.info('Node cleanup completed', { nodeId: this.nodeId });
      } catch (error: any) {
        // Only log as warning if it's a client closed error during shutdown
        if (error.name === 'ClientClosedError') {
          this.logger.warn('Redis client already closed during shutdown');
        } else {
          this.logger.error('Error during node shutdown:', error);
        }
      }
    }

    // Execute any additional shutdown handlers
    for (const handler of this.shutdownHandlers) {
      try {
        await handler();
      } catch (error: any) {
        this.logger.error('Error in shutdown handler:', error);
      }
    }
  }

  /**
   * Add a custom shutdown handler
   */
  addShutdownHandler(handler: () => Promise<void>): void {
    this.shutdownHandlers.push(handler);
  }

  // NOTE: Process signal handling (SIGTERM/SIGINT/SIGUSR2/uncaughtException/
  // unhandledRejection) is owned exclusively by src/server.js. Each service
  // exposes a `shutdown()` method that the centralized handler invokes.
  // See R2 bug #3: per-service `process.on` registrations leaked listeners
  // and raced server.js's shutdown chain (which owns process.exit).
}

export = NodeManager;
