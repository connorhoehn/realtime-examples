// realtime-fanout/chat/dm-groups.ts
//
// Who is in a hashed group DM (`chat:dmg:<hash>`, call lobby `dmg:<hash>`).
//
// A DM whose member-addressed name would pass 100 characters is named by a
// hash of its sorted member ids instead (realtime-modules `dmChatChannelFor`),
// and a hash cannot be read back. Since realtime-modules 0.146.0 the chat and
// call services refuse every action on a `dmg` channel or lobby unless the
// host's `resolveDmGroupMembers` names its members.
//
// The member list is recorded when the group is created (POST
// /api/chat/dm-groups): one chat-conversations row per member, `peers` = the
// members, the same rows the conversations rail reads. A list counts only if
// it hashes to the channel's own hash, so a row someone else wrote for the
// channel (a pin or mute PATCH seeds `peers: [self]`) can never widen it, and
// a group created before this existed has no such row and stays refused.
//
// The library asks synchronously, so lookups answer from memory. Memory is
// filled by the create call, by a peer replica's create (pub/sub), by a
// connecting user's own conversations (`warmForUser`), and on a miss by a
// background read of the channel's rows; the miss itself is refused.

import { QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { dmChatChannelFor } = require('@connorhoehn/realtime-modules/chat') as {
    dmChatChannelFor: (userIds: string[]) => string;
};

const GROUP_PREFIX = 'chat:dmg:';
/** Rolling retention of the rows, the same 90 days as every chat-conversations row. */
const TTL_SECONDS = 90 * 24 * 60 * 60;
/** Upper bound on one group; the hash form starts around five or six people. */
export const DM_GROUP_MAX_MEMBERS = 50;
const MAX_USER_ID_LENGTH = 128;
/** Cross-replica announcement of a created group. */
export const DM_GROUP_CREATED_TOPIC = 'chat:dm-group:created';

/**
 * The hash segment of a hashed group DM, from a chat channel or a call lobby
 * in any of the forms realtime-modules recognises (`chat:dmg:<h>`,
 * `chat:acme:dmg:<h>`, `dmg:<h>`, `acme:dmg:<h>`). Null for anything else.
 */
export function dmGroupHashOf(channelOrLobby: string): string | null {
    if (typeof channelOrLobby !== 'string' || !channelOrLobby) return null;
    const segments = channelOrLobby.split(':');
    for (let i = 0; i < segments.length - 1; i++) {
        if (segments[i] === 'dm') return null;
        if (segments[i] === 'dmg') {
            const rest = segments.slice(i + 1);
            const hash = rest.length === 1 ? rest[0] : undefined;
            return hash && /^[0-9a-f]{1,64}$/.test(hash) ? hash : null;
        }
    }
    return null;
}

/** The members, sorted and de-duplicated, or the reason they are not a group. */
export function normalizeDmGroupMembers(members: unknown): { members: string[] } | { error: string } {
    if (!Array.isArray(members)) return { error: 'members must be an array of user ids' };
    const out = new Set<string>();
    for (const m of members) {
        if (typeof m !== 'string' || m.length === 0 || m.length > MAX_USER_ID_LENGTH || m.includes(':')) {
            return { error: 'every member must be a user id of 1-128 characters without ":"' };
        }
        out.add(m);
    }
    if (out.size < 2) return { error: 'a group needs at least two members' };
    if (out.size > DM_GROUP_MAX_MEMBERS) return { error: `a group has at most ${DM_GROUP_MAX_MEMBERS} members` };
    return { members: Array.from(out).sort() };
}

/** The canonical channel for these members: `chat:dm:a:b` or `chat:dmg:<hash>`. */
export function dmChannelForMembers(members: string[]): string {
    return dmChatChannelFor(members);
}

/** True when `members` is exactly the set the channel's hash was made from. */
export function membersMatchDmGroup(channelOrLobby: string, members: unknown): boolean {
    const hash = dmGroupHashOf(channelOrLobby);
    if (!hash) return false;
    const parsed = normalizeDmGroupMembers(members);
    if ('error' in parsed) return false;
    const canonical = dmChannelForMembers(parsed.members);
    return canonical.startsWith(GROUP_PREFIX) && canonical.slice(GROUP_PREFIX.length) === hash;
}

/** Where member lists live. `peersFor` answers every `peers` list stored for the channel. */
export interface DmGroupStore {
    saveMembers(channel: string, members: string[]): Promise<void>;
    peersFor(channel: string): Promise<string[][]>;
    channelsForUser(userId: string): Promise<Array<{ channel: string; peers: string[] }>>;
}

/**
 * The chat-conversations table (PK `userId`, SK `channel`, GSI `channel-index`)
 * as a DmGroupStore. Rows are written with UpdateItem so a member's own pin /
 * mute / section and the last-message fields are left alone.
 */
export class DdbDmGroupStore implements DmGroupStore {
    private readonly client: any;
    private readonly tableName: string;
    private readonly channelIndexName: string;
    private readonly now: () => number;

    constructor(opts: { ddbClient: any; tableName: string; channelIndexName?: string; now?: () => number }) {
        if (!opts?.ddbClient) throw new Error('DdbDmGroupStore: ddbClient is required');
        if (!opts.tableName) throw new Error('DdbDmGroupStore: tableName is required');
        this.client = opts.ddbClient;
        this.tableName = opts.tableName;
        this.channelIndexName = opts.channelIndexName ?? 'channel-index';
        this.now = opts.now ?? Date.now;
    }

    async saveMembers(channel: string, members: string[]): Promise<void> {
        const at = new Date(this.now()).toISOString();
        const ttl = String(Math.floor(this.now() / 1000) + TTL_SECONDS);
        const peers = JSON.stringify(members);
        await Promise.all(members.map((userId) => this.client.send(new UpdateItemCommand({
            TableName: this.tableName,
            Key: { userId: { S: userId }, channel: { S: channel } },
            UpdateExpression: 'SET peers = :peers, joinedAt = if_not_exists(joinedAt, :at), #ttl = :ttl',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: { ':peers': { S: peers }, ':at': { S: at }, ':ttl': { N: ttl } },
        }))));
    }

    async peersFor(channel: string): Promise<string[][]> {
        const out: string[][] = [];
        let ExclusiveStartKey: any;
        let pages = 0;
        do {
            const res = await this.client.send(new QueryCommand({
                TableName: this.tableName,
                IndexName: this.channelIndexName,
                KeyConditionExpression: 'channel = :c',
                ExpressionAttributeValues: { ':c': { S: channel } },
                ProjectionExpression: 'peers',
                ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
            }));
            for (const item of res?.Items ?? []) out.push(parsePeers(item?.peers?.S));
            ExclusiveStartKey = res?.LastEvaluatedKey;
            pages += 1;
        } while (ExclusiveStartKey && pages < 5);
        return out;
    }

    async channelsForUser(userId: string): Promise<Array<{ channel: string; peers: string[] }>> {
        const res = await this.client.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'userId = :u',
            ExpressionAttributeValues: { ':u': { S: userId } },
            ProjectionExpression: 'channel, peers',
            Limit: 200,
        }));
        return (res?.Items ?? [])
            .map((item: any) => ({ channel: item?.channel?.S ?? '', peers: parsePeers(item?.peers?.S) }))
            .filter((row: { channel: string }) => dmGroupHashOf(row.channel) !== null);
    }
}

function parsePeers(raw: unknown): string[] {
    if (typeof raw !== 'string') return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((p) => typeof p === 'string') : [];
    } catch {
        return [];
    }
}

type Logger = { warn?: (...args: any[]) => void; info?: (...args: any[]) => void };
/** A pub/sub slice: `publish(topic, payload)` and `subscribe(topic, handler) => unsubscribe`. */
export interface DmGroupPubSub {
    publish(topic: string, payload: string): unknown;
    subscribe(topic: string, handler: (payload: string) => void): () => void;
}

/**
 * The gateway's answer to `resolveDmGroupMembers`, for chat channels and call
 * lobbies alike: keyed by the hash, which is the same whatever prefix the
 * channel or lobby carries.
 */
export class DmGroupDirectory {
    private readonly store: DmGroupStore | null;
    private readonly logger: Logger | null;
    private readonly pubSub: DmGroupPubSub | null;
    private readonly maxEntries: number;
    private readonly known = new Map<string, string[]>();
    private readonly loading = new Map<string, Promise<string[] | null>>();
    private unsubscribe: (() => void) | null = null;

    constructor(opts: { store?: DmGroupStore | null; logger?: Logger | null; pubSub?: DmGroupPubSub | null; maxEntries?: number } = {}) {
        this.store = opts.store ?? null;
        this.logger = opts.logger ?? null;
        this.pubSub = opts.pubSub ?? null;
        this.maxEntries = opts.maxEntries ?? 50_000;
        if (this.pubSub) {
            this.unsubscribe = this.pubSub.subscribe(DM_GROUP_CREATED_TOPIC, (payload) => {
                try {
                    const { channel, members } = JSON.parse(payload);
                    this.remember(channel, members);
                } catch { /* a malformed announcement teaches nothing */ }
            });
        }
    }

    /**
     * Synchronous lookup for realtime-modules. Unknown ⇒ null (refused) and a
     * background read so the next attempt can succeed.
     */
    resolve(channelOrLobby: string): string[] | null {
        const hash = dmGroupHashOf(channelOrLobby);
        if (!hash) return null;
        const members = this.known.get(hash);
        if (members) return members.slice();
        void this.members(channelOrLobby).catch(() => null);
        return null;
    }

    /** Async lookup (HTTP routes): memory, then the stored rows. */
    async members(channelOrLobby: string): Promise<string[] | null> {
        const hash = dmGroupHashOf(channelOrLobby);
        if (!hash) return null;
        const cached = this.known.get(hash);
        if (cached) return cached.slice();
        if (!this.store) return null;
        const channel = `${GROUP_PREFIX}${hash}`;
        let pending = this.loading.get(hash);
        if (!pending) {
            pending = (async () => {
                try {
                    for (const peers of await this.store!.peersFor(channel)) {
                        if (this.remember(channel, peers)) return this.known.get(hash)!.slice();
                    }
                } catch (err: any) {
                    this.logger?.warn?.(`[dm-groups] member read failed for ${channel}: ${err?.message ?? err}`);
                }
                return null;
            })().finally(() => { this.loading.delete(hash); });
            this.loading.set(hash, pending);
        }
        return pending;
    }

    /** Learn a member list, only when it hashes to the channel. True when accepted. */
    remember(channelOrLobby: string, members: unknown): boolean {
        if (!membersMatchDmGroup(channelOrLobby, members)) return false;
        const hash = dmGroupHashOf(channelOrLobby)!;
        const parsed = normalizeDmGroupMembers(members) as { members: string[] };
        this.known.delete(hash);
        this.known.set(hash, parsed.members);
        if (this.known.size > this.maxEntries) {
            const oldest = this.known.keys().next().value;
            if (oldest !== undefined) this.known.delete(oldest);
        }
        return true;
    }

    /**
     * Create (or re-open) a DM among `members` on behalf of `creatorUserId`,
     * who is always one of them. A small group is member-addressed and needs
     * nothing stored; a hashed group's members are stored, remembered here
     * and announced to the other replicas.
     */
    async create(creatorUserId: string, members: unknown): Promise<{ channel: string; members: string[]; stored: boolean }> {
        if (typeof creatorUserId !== 'string' || !creatorUserId) throw new DmGroupError(401, 'an authenticated user is required');
        const parsed = normalizeDmGroupMembers(Array.isArray(members) ? [creatorUserId, ...members] : members);
        if ('error' in parsed) throw new DmGroupError(400, parsed.error);
        const channel = dmChannelForMembers(parsed.members);
        if (!channel.startsWith(GROUP_PREFIX)) return { channel, members: parsed.members, stored: false };
        if (!this.store) throw new DmGroupError(503, 'group conversations need the conversations index');
        await this.store.saveMembers(channel, parsed.members);
        this.remember(channel, parsed.members);
        try {
            await this.pubSub?.publish(DM_GROUP_CREATED_TOPIC, JSON.stringify({ channel, members: parsed.members }));
        } catch (err: any) {
            this.logger?.warn?.(`[dm-groups] announce failed for ${channel}: ${err?.message ?? err}`);
        }
        return { channel, members: parsed.members, stored: true };
    }

    /** Remember the hashed groups a connecting user belongs to. Never throws. */
    async warmForUser(userId: string): Promise<number> {
        if (!this.store || !userId) return 0;
        let learned = 0;
        try {
            for (const row of await this.store.channelsForUser(userId)) {
                if (row.peers.includes(userId) && this.remember(row.channel, row.peers)) learned += 1;
            }
        } catch (err: any) {
            this.logger?.warn?.(`[dm-groups] warm failed for ${userId}: ${err?.message ?? err}`);
        }
        return learned;
    }

    dispose(): void {
        try { this.unsubscribe?.(); } catch { /* */ }
        this.unsubscribe = null;
    }
}

export class DmGroupError extends Error {
    constructor(readonly statusCode: number, message: string) {
        super(message);
        this.name = 'DmGroupError';
    }
}
