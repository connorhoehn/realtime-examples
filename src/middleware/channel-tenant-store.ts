// src/middleware/channel-tenant-store.ts
//
// The shared half of the first-use tenant binding of `room:*` and `chat:dm*`
// channels (see authz-middleware.ts). One Redis key per channel names its
// tenant; the first tenant admitted writes it, atomically, and every node and
// every restart reads the same answer. The gate itself is synchronous, so the
// answer is copied into its local map before the check runs.
//
// Without Redis, or while it fails, the local map alone decides, as before.

import { isBoundChannel, adoptChannelTenant, wouldAdmitToChannel } from './authz-middleware';

const KEY_PREFIX = 'websocket:channel-tenant:';
/** Unused this long, a name is free again. Each check renews it. */
const BINDING_TTL_SECONDS = 30 * 24 * 60 * 60;
/** How long a node trusts the answer it copied before asking again. */
const CONFIRMED_MS = 60_000;
const CONFIRMED_MAX = 50_000;
const LOOKUP_TIMEOUT_MS = 1_000;
const MAX_CHANNELS_PER_FRAME = 256;
/** Service prefixes a room or DM name can be wrapped in (router-channel-access.ts). */
const WRAPPERS = ['reactions:', 'cursor:'];

/** Read the tenant, claiming the name for ARGV[1] if nobody has it. */
const CLAIM_LUA = [
  "local owner = redis.call('GET', KEYS[1])",
  "if not owner and ARGV[1] ~= '' then",
  "  redis.call('SET', KEYS[1], ARGV[1])",
  '  owner = ARGV[1]',
  'end',
  "if owner then redis.call('EXPIRE', KEYS[1], ARGV[2]) end",
  'return owner',
].join('\n');

let redis: any = null;
let logger: any = null;
const confirmedUntil = new Map<string, number>();

export function setChannelTenantStore(redisClient: any, log: any = null): void {
    redis = redisClient && typeof redisClient.eval === 'function' ? redisClient : null;
    logger = log;
    confirmedUntil.clear();
}

export function isTenantBoundChannel(channel: string): boolean {
    return isBoundChannel(unwrap(channel));
}

function unwrap(channel: string): string {
    const prefix = WRAPPERS.find((p) => channel.startsWith(p));
    return prefix ? channel.slice(prefix.length) : channel;
}

/** The room and DM channels a client frame names, however its service spells them. */
export function tenantChannelsOf(service: string, data: Record<string, unknown>): string[] {
    const found = new Set<string>();
    const visit = (value: unknown, field: string, depth: number): void => {
        if (found.size >= MAX_CHANNELS_PER_FRAME) return;
        if (typeof value === 'string') {
            // Only fields that name a channel: message text must not claim one.
            if (!value || value.length > 512 || !/channel|room|slug|lobby/i.test(field)) return;
            if (isTenantBoundChannel(value)) found.add(unwrap(value));
            // The room service names a room by its slug alone.
            else if (service === 'room' && /slug|room/i.test(field)) found.add(`room:${value}`);
            // The chat service adds its own prefix to a DM name.
            else if (/^dmg?:/.test(value)) found.add(`chat:${value}`);
        } else if (Array.isArray(value)) {
            if (depth < 2) for (const item of value.slice(0, MAX_CHANNELS_PER_FRAME)) visit(item, field, depth + 1);
        } else if (value && typeof value === 'object' && depth < 1) {
            for (const [key, item] of Object.entries(value)) visit(item, key, depth + 1);
        }
    };
    for (const [key, value] of Object.entries(data)) visit(value, key, 0);
    return [...found];
}

/**
 * Make the gate's local view of these channels agree with the shared store. A
 * channel nobody owns is claimed for the caller's tenant only when the gate
 * would admit them to it.
 */
export async function preauthorizeTenantChannels(userContext: any, channels: string[]): Promise<void> {
    if (!redis || !userContext) return;
    const now = Date.now();
    const pending = channels.map(unwrap).filter((c) => isBoundChannel(c) && !((confirmedUntil.get(c) ?? 0) > now));
    await Promise.all(pending.map((channel) => resolveOne(userContext, channel)));
}

async function resolveOne(userContext: any, channel: string): Promise<void> {
    const org = typeof userContext.orgId === 'string' ? userContext.orgId : '';
    const claim = org !== '' && wouldAdmitToChannel(userContext, channel) ? org : '';
    let timer: NodeJS.Timeout | undefined;
    try {
        const owner = await Promise.race([
            redis.eval(CLAIM_LUA, { keys: [KEY_PREFIX + channel], arguments: [claim, String(BINDING_TTL_SECONDS)] }),
            new Promise((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('timeout')), LOOKUP_TIMEOUT_MS);
            }),
        ]);
        if (typeof owner !== 'string' || owner === '') return;
        adoptChannelTenant(channel, owner);
        confirmedUntil.delete(channel);
        confirmedUntil.set(channel, Date.now() + CONFIRMED_MS);
        if (confirmedUntil.size > CONFIRMED_MAX) confirmedUntil.delete(confirmedUntil.keys().next().value as string);
    } catch (err: any) {
        logger?.warn?.('Channel tenant lookup failed; using this node\'s own binding', { error: err?.message });
    } finally {
        if (timer) clearTimeout(timer);
    }
}
