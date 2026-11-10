// e2e/verifiers/redisVerifier.ts
//
// Assertions on Redis state shared between gateway + LVS SFU. Local Tilt
// exposes the wsg-realtime-examples-redis pod on host port 16379 (see
// Tiltfile HOST_PORT_REDIS). Both services point at the same Redis so
// that quota counters (LVS) and room/cross-node hashes (gateway) live
// in one namespace.
//
// Key conventions (cross-referenced from source):
//   quota:stream-slots:<account>            (ZSET) LVS QuotaEnforcer — one member per live
//                                                  publisher slot, score = expiry (ms epoch);
//                                                  members at or past their expiry are not live
//   quota:stream-slot-owners:<account>      (HASH) LVS QuotaEnforcer — slot member → owning session
//   quota:streams:<account>                 (INT)  LVS QuotaEnforcer legacy counter, still
//                                                  charged by publishes that name no slot
//   quota:viewers:<arn>                     (INT)  LVS QuotaEnforcer
//   room:members:<slug>                     (ZSET) RoomStateStore — member=clientId, score=joinedAtMs
//   room:client:<clientId>                  (STR)  RoomStateStore reverse-index
//   presence:<clientId>                     (HASH) presence-service registry entries (DC presenceRegistry façade)
//   websocket:user:<userId>:clients         (HASH) NodeManager cross-node fanout

import { createClient, type RedisClientType } from 'redis';

const DEFAULT_URL = process.env.REDIS_URL ?? 'redis://localhost:16379';

export interface RedisVerifierOptions {
  url?: string;
}

export interface PresenceRegistryEntry {
  clientId: string;
  presence: Record<string, unknown>;
  raw: Record<string, string>;
}

export class RedisVerifier {
  private client: RedisClientType | null = null;
  private readonly url: string;

  constructor(opts: RedisVerifierOptions = {}) {
    this.url = opts.url ?? DEFAULT_URL;
  }

  /** Lazy-connect — first call opens the socket. */
  private async getClient(): Promise<RedisClientType> {
    if (this.client && this.client.isOpen) return this.client;
    const client: RedisClientType = createClient({ url: this.url });
    // Default error handler — surface unexpected disconnects in test logs
    // but don't crash the verifier (the next op will reconnect).
    client.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.warn('[RedisVerifier] client error:', (err as Error).message);
    });
    await client.connect();
    this.client = client;
    return client;
  }

  /** Close the connection — call from test teardown to avoid leaked sockets. */
  async close(): Promise<void> {
    if (this.client && this.client.isOpen) {
      try {
        await this.client.quit();
      } catch {
        /* ignore */
      }
    }
    this.client = null;
  }

  // ── Quota counters ──────────────────────────────────────────────────

  /**
   * Live streams LVS counts against the account's concurrent-stream limit:
   * the unexpired members of the slot set plus the legacy counter, the same
   * sum QuotaEnforcer.checkConcurrentStreams takes. An expired slot member is
   * one LVS prunes on its next read, so it is not counted here either.
   */
  async getStreamCounter(account = 'default'): Promise<number> {
    const c = await this.getClient();
    const [slots, legacy] = await Promise.all([
      c.zCount(`quota:stream-slots:${account}`, `(${Date.now()}`, '+inf'),
      c.get(`quota:streams:${account}`),
    ]);
    return (Number(slots) || 0) + (legacy === null ? 0 : Number(legacy) || 0);
  }

  async getViewerCounter(arn: string): Promise<number> {
    const c = await this.getClient();
    const v = await c.get(`quota:viewers:${arn}`);
    return v === null ? 0 : Number(v) || 0;
  }

  // ── Room occupancy ──────────────────────────────────────────────────

  async getRoomMembers(slug: string): Promise<string[]> {
    const c = await this.getClient();
    try {
      const members = await c.zRange(`room:members:${slug}`, 0, -1);
      return Array.isArray(members) ? members : [];
    } catch {
      return [];
    }
  }

  async countRoomMembers(slug: string): Promise<number> {
    const c = await this.getClient();
    try {
      return await c.zCard(`room:members:${slug}`);
    } catch {
      return 0;
    }
  }

  // ── Presence ────────────────────────────────────────────────────────

  async getPresenceRegistry(): Promise<PresenceRegistryEntry[]> {
    const c = await this.getClient();
    const out: PresenceRegistryEntry[] = [];
    for await (const key of c.scanIterator({ MATCH: 'presence:*', COUNT: 200 })) {
      // scanIterator may yield string | string[] depending on redis client version
      const keys = Array.isArray(key) ? key : [key];
      for (const k of keys) {
        if (typeof k !== 'string') continue;
        try {
          const raw = await c.hGetAll(k);
          // skip non-hash keys (e.g. composite presence:<channel>:<id> kept
          // by pub-sub subscriptions, not the registry entity HASH).
          if (!raw || Object.keys(raw).length === 0) continue;
          const clientId = k.replace(/^presence:/, '');
          let presence: Record<string, unknown> = {};
          if (typeof raw.presence === 'string') {
            try { presence = JSON.parse(raw.presence); } catch { /* leave empty */ }
          } else {
            // some writers store flat fields — surface raw
            presence = { ...raw };
          }
          out.push({ clientId, presence, raw });
        } catch {
          /* skip unreadable key */
        }
      }
    }
    return out;
  }

  // ── Cross-node user→clients hash ────────────────────────────────────

  async getUserClientsHash(userId: string): Promise<Record<string, string>> {
    const c = await this.getClient();
    try {
      const h = await c.hGetAll(`websocket:user:${userId}:clients`);
      return h ?? {};
    } catch {
      return {};
    }
  }

  // ── Cleanup ─────────────────────────────────────────────────────────

  async resetQuotas(): Promise<void> {
    const c = await this.getClient();
    // Delete every stream slot set and its owner hash, the legacy stream
    // counters, and the viewer counters.
    const patterns = ['quota:stream-slots:*', 'quota:stream-slot-owners:*', 'quota:streams:*', 'quota:viewers:*'];
    for (const pattern of patterns) {
      const batch: string[] = [];
      for await (const key of c.scanIterator({ MATCH: pattern, COUNT: 200 })) {
        const keys = Array.isArray(key) ? key : [key];
        for (const k of keys) {
          if (typeof k === 'string') batch.push(k);
        }
        if (batch.length >= 200) {
          await c.del(batch).catch(() => 0);
          batch.length = 0;
        }
      }
      if (batch.length) await c.del(batch).catch(() => 0);
    }
  }

  async clearRoomMembers(slug: string): Promise<void> {
    const c = await this.getClient();
    await c.del(`room:members:${slug}`).catch(() => 0);
  }
}
