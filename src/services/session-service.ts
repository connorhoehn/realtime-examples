// src/services/session-service.ts
import crypto from 'crypto';
import { LRUCache } from 'lru-cache';
import { withSpan } from 'distributed-core';
import {
  SESSION_TTL_SEC,
  SESSION_LRU_MAX,
  SESSION_DEGRADED_WRITE_QUEUE_MAX,
} from '../config/constants';
import { recordSessionRestoreOutcome } from '../observability/metrics';

/**
 * SessionService manages client session tokens for reconnection support.
 *
 * Audit #17 (sev-4-on-Redis-down): Redis is the SHARED source of truth for
 * sessions across nodes. The local `LRUCache` is a per-node read cache only;
 * it must never be authoritative when Redis is healthy. This guarantees that
 * a client reconnecting to a different node after a token-refresh or pod
 * reschedule does NOT face a forced re-auth race.
 *
 * Read semantics:
 *   - When Redis is available: Redis-first → on hit, refresh LRU and return.
 *     On Redis miss, return null (do NOT fall back to LRU; LRU may be stale).
 *   - When Redis is unavailable (degraded): fall back to LRU + warn log,
 *     so an in-flight reconnect on the same node still works.
 *
 * Write semantics:
 *   - Write-through to both LRU and Redis. Redis errors are swallowed (warn
 *     log) so callers never block on Redis. The failed write is enqueued on
 *     a bounded retry queue; the next healthy Redis-touching call drains it.
 *
 * Invalidation:
 *   - `destroySession()` removes from both Redis and LRU.
 */
class SessionService {
  redis: any;
  logger: any;
  messageRouter: any;
  sessionTTL: number;
  localSessionStore: LRUCache<string, any>;
  /** Bounded queue of pending Redis writes when Redis is down. Audit #17. */
  degradedWriteQueue: Array<{ key: string; value: string; ttl: number }>;
  degradedWriteQueueMax: number;

  constructor(redisClient: any, logger: any, messageRouter: any = null) {
    this.redis = redisClient;
    this.logger = logger;
    this.messageRouter = messageRouter; // For redisAvailable check
    this.sessionTTL = SESSION_TTL_SEC;
    this.localSessionStore = new LRUCache<string, any>({
      max: SESSION_LRU_MAX,
      ttl: this.sessionTTL * 1000,
      updateAgeOnGet: true, // Accessing a session refreshes its TTL
    });
    this.degradedWriteQueue = [];
    this.degradedWriteQueueMax = SESSION_DEGRADED_WRITE_QUEUE_MAX;
  }

  /**
   * Create a new session for a client
   * @param {string} clientId - Client identifier
   * @param {object} userContext - User authentication context
   * @returns {Promise<string>} Session token (UUID)
   */
  async createSession(clientId: string, userContext: any): Promise<string> {
    return withSpan(
      'session.createSession',
      {
        'rpc.method': 'SessionService.createSession',
        'session.clientId': clientId,
      },
      async (span) => {
        const sessionToken = crypto.randomUUID();
        const sessionData = {
          clientId,
          userContext,
          subscriptions: [] as string[],
          createdAt: Date.now(),
          expiresAt: Date.now() + (this.sessionTTL * 1000)
        };

        const key = `session:${sessionToken}`;
        const value = JSON.stringify(sessionData);

        // Write-through to local cache so same-node reconnects are fast.
        this.localSessionStore.set(key, sessionData);

        // Write-through to Redis (shared source of truth across nodes).
        const redisOk = await this._writeRedis(key, value);
        span.setAttribute('session.redis.persisted', redisOk);
        return sessionToken;
      },
      { tracerName: 'gateway' },
    );
  }

  /**
   * Restore a session from Redis or local cache
   * @param {string} sessionToken - Session token to restore
   * @returns {Promise<object|null>} Session data or null if expired/not found
   */
  async restoreSession(sessionToken: string, { renew = true }: { renew?: boolean } = {}): Promise<any> {
    return withSpan(
      'session.restoreSession',
      {
        'rpc.method': 'SessionService.restoreSession',
      },
      async (span) => {
        const key = `session:${sessionToken}`;

        // Redis is the cross-node source of truth. When healthy, Redis's
        // answer wins — including a CLEAN MISS (audit #17: an invalidation
        // on another node must be visible here even if our LRU still has a
        // stale copy). LRU only services reads when Redis ERRORS or is
        // marked unavailable upstream.
        if (this.isRedisAvailable()) {
          try {
            const value = await this.redis.get(key);
            // Opportunistically drain any queued degraded-mode writes now
            // that Redis answered. Best-effort, fire-and-forget.
            void this._drainDegradedQueue();
            if (value) {
              let session: any;
              try {
                session = JSON.parse(value);
              } catch (parseErr) {
                // Corrupted value in Redis — treat as Redis-error and let
                // the LRU fallback path service the read so an in-flight
                // user reconnect is not nuked by a single bad blob.
                this.logger.warn('Redis error during session restore, checking local cache');
                session = null;
              }
              if (session) {
                // Check expiry
                if (session.expiresAt < Date.now()) {
                  await this.redis.del(key);
                  this.localSessionStore.delete(key);
                  this.logger.debug('Session expired', { sessionToken });
                  span.setAttribute('session.outcome', 'expired');
                  recordSessionRestoreOutcome('expired');
                  return null;
                }
                // A session in use does not expire under its user.
                if (renew) await this._renew(key, session);
                // Sync to local cache
                this.localSessionStore.set(key, session);
                this.logger.debug('Session restored from Redis', { sessionToken });
                span.setAttribute('session.outcome', 'redis-hit');
                // Emit both the tier-specific outcome and the success roll-up
                // so operators can query either dimension.
                recordSessionRestoreOutcome('redis_hit');
                recordSessionRestoreOutcome('success');
                return session;
              }
            } else {
              // Redis answered cleanly with no session for this key.
              // Evict any stale LRU copy (cross-node invalidation
              // propagation, audit #17) and return null.
              this.localSessionStore.delete(key);
              this.logger.debug('Session not found', { sessionToken });
              span.setAttribute('session.outcome', 'miss');
              recordSessionRestoreOutcome('miss');
              return null;
            }
          } catch (err) {
            this.logger.warn('Redis error during session restore, checking local cache');
          }
        }

        // Degraded fallback to local cache. Only reached when Redis is
        // unavailable (router flag) or errored above. LRU built-in TTL
        // handles expiry automatically.
        const session = this.localSessionStore.get(key);
        if (!session) {
          this.logger.debug('Session not found', { sessionToken });
          span.setAttribute('session.outcome', 'miss');
          recordSessionRestoreOutcome('miss');
          return null;
        }

        this.logger.debug('Session restored from local cache', { sessionToken });
        span.setAttribute('session.outcome', 'local-hit');
        recordSessionRestoreOutcome('local_hit');
        recordSessionRestoreOutcome('success');
        return session;
      },
      { tracerName: 'gateway' },
    );
  }

  /**
   * Update subscriptions for an existing session
   * @param {string} sessionToken - Session token
   * @param {string[]} subscriptions - Array of channel IDs
   * @returns {Promise<boolean>} True if updated, false if session not found
   */
  async updateSubscriptions(sessionToken: string, subscriptions: string[]): Promise<boolean> {
    return withSpan(
      'session.updateSubscriptions',
      {
        'rpc.method': 'SessionService.updateSubscriptions',
        'session.subscriptions.count': subscriptions.length,
      },
      async (span) => {
        const key = `session:${sessionToken}`;
        const session = await this.restoreSession(sessionToken, { renew: false });
        if (!session) {
          this.logger.debug('Cannot update subscriptions for non-existent session', { sessionToken });
          span.setAttribute('session.outcome', 'not-found');
          return false;
        }

        session.subscriptions = subscriptions;
        // The write renews the Redis TTL; the session's own expiry goes with it.
        session.expiresAt = Date.now() + (this.sessionTTL * 1000);
        const value = JSON.stringify(session);

        this.localSessionStore.set(key, session);
        await this._writeRedis(key, value, 'subscriptions');
        return true;
      },
      { tracerName: 'gateway' },
    );
  }

  /**
   * Destroy a session (logout, token rotation, explicit invalidation).
   * Removes from both Redis and the local LRU. Safe to call when Redis is
   * down — LRU eviction still happens; Redis DEL is best-effort.
   * Audit #17.
   * @param {string} sessionToken - Session token to destroy
   * @returns {Promise<boolean>} True if any tier acknowledged the delete
   */
  async destroySession(sessionToken: string): Promise<boolean> {
    return withSpan(
      'session.destroySession',
      {
        'rpc.method': 'SessionService.destroySession',
      },
      async (span) => {
        const key = `session:${sessionToken}`;
        const hadLocal = this.localSessionStore.delete(key);
        // A write queued while Redis was down must not bring it back.
        this.degradedWriteQueue = this.degradedWriteQueue.filter((op) => op.key !== key);
        let redisOk = false;
        if (this.isRedisAvailable()) {
          try {
            const r = await this.redis.del(key);
            redisOk = Number(r) > 0;
          } catch (err) {
            this.logger.warn('Redis unavailable during session destroy, evicted locally only');
          }
        } else {
          this.logger.warn('Redis unavailable during session destroy, evicted locally only');
        }
        span.setAttribute('session.redis.deleted', redisOk);
        span.setAttribute('session.local.deleted', hadLocal);
        return hadLocal || redisOk;
      },
      { tracerName: 'gateway' },
    );
  }

  /**
   * Move a session's expiry on. Written only if the key still exists (XX), so
   * a session destroyed meanwhile stays destroyed. Best-effort.
   * @private
   */
  async _renew(key: string, session: any): Promise<void> {
    if (typeof this.redis.set !== 'function') return;
    session.expiresAt = Date.now() + (this.sessionTTL * 1000);
    try {
      await this.redis.set(key, JSON.stringify(session), { XX: true, EX: this.sessionTTL });
    } catch (err) {
      this.logger.debug('Session renewal failed; the previous expiry stands');
    }
  }

  /**
   * Write-through to Redis with degraded-mode queueing. Never throws.
   * Returns true if the write was acknowledged by Redis.
   * @private
   */
  async _writeRedis(key: string, value: string, kind: 'session' | 'subscriptions' = 'session'): Promise<boolean> {
    const downMsg = kind === 'subscriptions'
      ? 'Redis unavailable, subscriptions updated locally only'
      : 'Redis unavailable, session cached locally only';
    if (!this.isRedisAvailable()) {
      this._enqueueDegradedWrite(key, value);
      this.logger.warn(downMsg);
      return false;
    }
    try {
      await this.redis.setEx(key, this.sessionTTL, value);
      this.logger.debug('Session persisted to Redis');
      return true;
    } catch (err) {
      this._enqueueDegradedWrite(key, value);
      this.logger.warn(downMsg);
      return false;
    }
  }

  /**
   * Push a failed Redis write onto the bounded retry queue. Drops oldest
   * when the queue is full so memory stays bounded under a long outage.
   * @private
   */
  _enqueueDegradedWrite(key: string, value: string): void {
    if (this.degradedWriteQueue.length >= this.degradedWriteQueueMax) {
      this.degradedWriteQueue.shift(); // drop oldest
    }
    this.degradedWriteQueue.push({ key, value, ttl: this.sessionTTL });
  }

  /**
   * Best-effort drain of the degraded-write queue. Called when a Redis read
   * succeeds (signal that Redis is back). Stops on first failure to avoid
   * cascading errors.
   * @private
   */
  async _drainDegradedQueue(): Promise<void> {
    if (this.degradedWriteQueue.length === 0) return;
    if (!this.isRedisAvailable()) return;
    const pending = this.degradedWriteQueue.splice(0);
    for (let i = 0; i < pending.length; i++) {
      const op = pending[i];
      if (!op) continue;
      try {
        await this.redis.setEx(op.key, op.ttl, op.value);
      } catch (err) {
        // Redis flapped again; re-queue the remainder (from this op onward)
        // at the front of the queue and bail. Subsequent writes will sit
        // behind the unflushed ones for ordering stability.
        this.degradedWriteQueue.unshift(...pending.slice(i));
        this.logger.warn('Redis re-failed mid-drain; pending writes re-queued');
        return;
      }
    }
    this.logger.debug('Drained degraded-mode session write queue');
  }

  /**
   * Check if Redis is available
   * @returns {boolean} True if Redis is available
   */
  isRedisAvailable(): boolean {
    return this.messageRouter ? this.messageRouter.redisAvailable : true;
  }
}

export = SessionService;
