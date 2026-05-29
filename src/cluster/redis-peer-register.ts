// cluster/redis-peer-register.ts
/**
 * RedisPeerRegister — Redis-backed peer registry for cluster seed discovery
 * (PR-W2.6, multi-node sprint W2).
 *
 * Why this exists
 * ---------------
 * Today's multi-node bootstrap uses a static seed list — either the
 * `CLUSTER_SEEDS` env var, or DC's static `transport.seedNodes` config.
 * Under autoscaling (or even routine rolling deploys), pod IPs churn and
 * the static list goes stale within minutes. A pod that scales up after
 * the list was rendered has nobody to gossip with on boot.
 *
 * The Redis path
 * --------------
 * Each gateway pod, on startup, registers its advertised address in a
 * Redis SET `gateway:peers:<env>` and a per-node HASH
 * `gateway:peer:<env>:<nodeId>` carrying { addr, registeredAt }. A
 * heartbeat re-applies the TTL well before expiry. On shutdown the
 * pod actively unregisters; on crash, the TTL reaps the stale entry.
 *
 * SeedDiscovery reads `listPeers()` at any moment to bootstrap, falling
 * back gracefully when Redis is unavailable.
 *
 * Key shape
 * ---------
 *   gateway:peers:<env>                    SET of nodeIds (live members)
 *   gateway:peer:<env>:<nodeId>            HASH { addr, registeredAt }
 *                                          → both keys expire after ttlSec
 *
 * TTL semantics
 * -------------
 * - On register: SADD + HSET + EXPIRE(ttlSec) on both keys.
 * - On heartbeat: EXPIRE(ttlSec) refresh, scheduled at ttlSec/2 so the
 *   key never goes within a heartbeat of expiry under normal load.
 * - On unregister: SREM + DEL — immediate, no wait for TTL.
 * - listPeers prunes opportunistically: a nodeId that's in the SET but
 *   whose HASH has expired is removed from the SET inline.
 *
 * Method-name probe
 * -----------------
 * Mirrors the v4/v5 (camelCase) vs. ioredis/distributed-core (snake_case)
 * probe pattern used in `RedisCallStateStore` so the same register can
 * sit on top of either client without injection plumbing.
 *
 * Boot-path discipline
 * --------------------
 * `register()` is fire-and-forget — it MUST NOT block boot. It logs and
 * fails soft on Redis errors so a Redis partition can never wedge a pod
 * from joining the gossip mesh.
 *
 * Caveat (DC integration gap)
 * ---------------------------
 * As of distributed-core v0.36.x, `Cluster.create` / `createCluster` accept
 * only a STATIC `transport.seedNodes: string[]`. There is no
 * "custom seed source" or "seedProvider" hook to pull peers live. This
 * register-only path:
 *   - lets operators see live peers in Redis (`SMEMBERS`)
 *   - lets the next DC release plug a live seed source on top of `listPeers()`
 *   - lets `bootstrapGatewayCluster` SNAPSHOT `listPeers()` at boot time
 *     to feed the static `seedNodes` array (vs. relying on the env var)
 * The DC API gap is tracked in MEMORY.md (npm-tag-resolution-bug note).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const DefaultLogger = require('../utils/logger');

// Minimal Redis surface — narrowed to the ops we need so tests can pass a
// stub without dragging in the real client. Mirrors the camelCase (node-redis
// v4) vs. snake_case (ioredis / distributed-core wrapper) split.
export interface PeerRegisterRedis {
    sadd?(key: string, ...members: string[]): Promise<unknown>;
    sAdd?(key: string, ...members: string[]): Promise<unknown>;
    srem?(key: string, ...members: string[]): Promise<unknown>;
    sRem?(key: string, ...members: string[]): Promise<unknown>;
    smembers?(key: string): Promise<string[]>;
    sMembers?(key: string): Promise<string[]>;
    hset?(key: string, field: string, value: string): Promise<unknown>;
    hSet?(key: string, fieldOrObj: string | Record<string, string>, value?: string): Promise<unknown>;
    hgetall?(key: string): Promise<Record<string, string> | null>;
    hGetAll?(key: string): Promise<Record<string, string> | null>;
    del?(...keys: string[]): Promise<unknown>;
    expire?(key: string, seconds: number): Promise<unknown>;
}

export interface PeerEntry {
    nodeId: string;
    addr: string;
}

export interface RedisPeerRegisterOptions {
    redisClient: PeerRegisterRedis;
    env: string;
    nodeId: string;
    advertisedAddr: string;
    /** TTL on the SET membership + per-peer HASH. Default 30s. */
    ttlSec?: number;
    /**
     * Heartbeat interval. The actual refresh fires at heartbeatIntervalSec/2
     * by default so we never come within a heartbeat of expiry. Default
     * derived from ttlSec/2 if not supplied.
     */
    heartbeatIntervalSec?: number;
    logger?: any;
}

const DEFAULT_TTL_SEC = 30;
const SET_KEY_PREFIX = 'gateway:peers:';
const HASH_KEY_PREFIX = 'gateway:peer:';

export class RedisPeerRegister {
    private readonly redis: PeerRegisterRedis;
    private readonly env: string;
    private readonly nodeId: string;
    private readonly advertisedAddr: string;
    private readonly ttlSec: number;
    private readonly heartbeatIntervalSec: number;
    private readonly logger: any;
    private heartbeatTimer: NodeJS.Timeout | null = null;
    private registered = false;
    private stopped = false;

    constructor(opts: RedisPeerRegisterOptions) {
        if (!opts || !opts.redisClient) throw new Error('RedisPeerRegister: redisClient is required');
        if (!opts.env) throw new Error('RedisPeerRegister: env is required');
        if (!opts.nodeId) throw new Error('RedisPeerRegister: nodeId is required');
        if (!opts.advertisedAddr) throw new Error('RedisPeerRegister: advertisedAddr is required');

        this.redis = opts.redisClient;
        this.env = opts.env;
        this.nodeId = opts.nodeId;
        this.advertisedAddr = opts.advertisedAddr;
        this.ttlSec = (opts.ttlSec != null && opts.ttlSec > 0) ? opts.ttlSec : DEFAULT_TTL_SEC;
        // Default heartbeat fires at ttl/2 so a single missed heartbeat still
        // leaves another full interval before expiry.
        const explicit = opts.heartbeatIntervalSec;
        this.heartbeatIntervalSec = (explicit != null && explicit > 0)
            ? explicit
            : Math.max(1, Math.floor(this.ttlSec / 2));
        this.logger = opts.logger || new (DefaultLogger as any)('redis-peer-register');
    }

    private setKey(): string { return `${SET_KEY_PREFIX}${this.env}`; }
    private hashKey(nodeId: string): string { return `${HASH_KEY_PREFIX}${this.env}:${nodeId}`; }

    /**
     * Register this node into the peer set. Idempotent. Fails-soft on
     * Redis errors so the boot path never wedges.
     *
     * After a successful register, schedules a heartbeat at
     * heartbeatIntervalSec/2 (NOT heartbeatIntervalSec — we refresh at half
     * the heartbeat window so a slow Redis round-trip can't push us past
     * the ttl boundary).
     */
    async register(): Promise<void> {
        if (this.stopped) return;
        try {
            await this.writeEntry();
            this.registered = true;
            this.scheduleHeartbeat();
            this.logger.info && this.logger.info('Registered in Redis peer set', {
                env: this.env,
                nodeId: this.nodeId,
                addr: this.advertisedAddr,
                ttlSec: this.ttlSec,
                heartbeatEverySec: this.heartbeatRefreshIntervalSec(),
            });
        } catch (err: any) {
            this.logger.warn && this.logger.warn('RedisPeerRegister.register failed (fail-soft)', {
                env: this.env,
                nodeId: this.nodeId,
                error: err && err.message,
            });
        }
    }

    /**
     * Stop heartbeats + remove this node from the set immediately.
     * Idempotent. Best-effort — a failure here still drops the local timer.
     */
    async unregister(): Promise<void> {
        this.stopped = true;
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
        if (!this.registered) return;
        try {
            await this.callSrem(this.setKey(), this.nodeId);
            await this.callDel(this.hashKey(this.nodeId));
            this.registered = false;
            this.logger.info && this.logger.info('Unregistered from Redis peer set', {
                env: this.env,
                nodeId: this.nodeId,
            });
        } catch (err: any) {
            this.logger.warn && this.logger.warn('RedisPeerRegister.unregister failed (best-effort)', {
                env: this.env,
                nodeId: this.nodeId,
                error: err && err.message,
            });
        }
    }

    /**
     * Snapshot of currently-live peers. Prunes opportunistically: any
     * nodeId in the SET whose per-node HASH has expired (TTL elapsed) is
     * removed from the SET inline.
     */
    async listPeers(): Promise<PeerEntry[]> {
        let members: string[] = [];
        try {
            members = (await this.callSmembers(this.setKey())) || [];
        } catch (err: any) {
            this.logger.warn && this.logger.warn('RedisPeerRegister.listPeers SMEMBERS failed', {
                error: err && err.message,
            });
            return [];
        }
        const peers: PeerEntry[] = [];
        const dead: string[] = [];
        for (const nodeId of members) {
            try {
                const hash = await this.callHgetall(this.hashKey(nodeId));
                if (hash && typeof hash.addr === 'string' && hash.addr.length > 0) {
                    peers.push({ nodeId, addr: hash.addr });
                } else {
                    // HASH expired (or never written) but SET still references
                    // the nodeId. Prune.
                    dead.push(nodeId);
                }
            } catch (err: any) {
                this.logger.debug && this.logger.debug('listPeers HGETALL failed for member', {
                    nodeId, error: err && err.message,
                });
            }
        }
        if (dead.length > 0) {
            // Fire-and-forget prune; not load-bearing for the returned list.
            try {
                await this.callSrem(this.setKey(), ...dead);
            } catch { /* best-effort */ }
        }
        return peers;
    }

    /**
     * Read-only accessor for testing/diagnostics. Mirrors the heartbeat
     * schedule interval.
     */
    heartbeatRefreshIntervalSec(): number {
        return Math.max(1, Math.floor(this.heartbeatIntervalSec / 2));
    }

    /**
     * Force a heartbeat now (test hook + diagnostics). Catches errors so a
     * failed heartbeat can never crash the timer.
     */
    async heartbeat(): Promise<void> {
        if (this.stopped || !this.registered) return;
        try {
            await this.writeEntry();
            this.logger.debug && this.logger.debug('RedisPeerRegister heartbeat ok', {
                env: this.env, nodeId: this.nodeId,
            });
        } catch (err: any) {
            this.logger.warn && this.logger.warn('RedisPeerRegister heartbeat failed', {
                env: this.env, nodeId: this.nodeId, error: err && err.message,
            });
        }
    }

    // ──────────────────────────────────────────────────────────────────
    // internals
    // ──────────────────────────────────────────────────────────────────

    private async writeEntry(): Promise<void> {
        const setKey = this.setKey();
        const hashKey = this.hashKey(this.nodeId);
        const registeredAt = String(Date.now());
        await this.callSadd(setKey, this.nodeId);
        await this.callHset(hashKey, 'addr', this.advertisedAddr);
        await this.callHset(hashKey, 'registeredAt', registeredAt);
        await this.callExpire(setKey, this.ttlSec);
        await this.callExpire(hashKey, this.ttlSec);
    }

    private scheduleHeartbeat(): void {
        if (this.heartbeatTimer) return;
        const refreshSec = this.heartbeatRefreshIntervalSec();
        this.heartbeatTimer = setInterval(() => {
            void this.heartbeat();
        }, refreshSec * 1000);
        // Don't keep the process alive solely for heartbeats.
        if (this.heartbeatTimer && typeof (this.heartbeatTimer as any).unref === 'function') {
            (this.heartbeatTimer as any).unref();
        }
    }

    // ── method-name probe wrappers (camelCase + snake_case) ──

    private async callSadd(key: string, ...members: string[]): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.sAdd === 'function') return r.sAdd(key, ...members);
        if (typeof r.sadd === 'function') return r.sadd(key, ...members);
        throw new Error('RedisPeerRegister: sAdd/sadd not available');
    }
    private async callSrem(key: string, ...members: string[]): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.sRem === 'function') return r.sRem(key, ...members);
        if (typeof r.srem === 'function') return r.srem(key, ...members);
        throw new Error('RedisPeerRegister: sRem/srem not available');
    }
    private async callSmembers(key: string): Promise<string[]> {
        const r: any = this.redis as any;
        if (typeof r.sMembers === 'function') return r.sMembers(key);
        if (typeof r.smembers === 'function') return r.smembers(key);
        throw new Error('RedisPeerRegister: sMembers/smembers not available');
    }
    private async callHset(key: string, field: string, value: string): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.hSet === 'function') return r.hSet(key, field, value);
        if (typeof r.hset === 'function') return r.hset(key, field, value);
        throw new Error('RedisPeerRegister: hSet/hset not available');
    }
    private async callHgetall(key: string): Promise<Record<string, string> | null> {
        const r: any = this.redis as any;
        if (typeof r.hGetAll === 'function') return r.hGetAll(key);
        if (typeof r.hgetall === 'function') return r.hgetall(key);
        throw new Error('RedisPeerRegister: hGetAll/hgetall not available');
    }
    private async callDel(...keys: string[]): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.del === 'function') return r.del(...keys);
        if (typeof r.unlink === 'function') return r.unlink(...keys);
        throw new Error('RedisPeerRegister: del/unlink not available');
    }
    private async callExpire(key: string, seconds: number): Promise<unknown> {
        const r: any = this.redis as any;
        if (typeof r.expire === 'function') return r.expire(key, seconds);
        throw new Error('RedisPeerRegister: expire not available');
    }
}

export default RedisPeerRegister;
