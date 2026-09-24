// work-node-presence-access.ts — who may see who else has a work-graph node
// open (NFR #153, the presence half).
//
// The Active Now node pane announces its viewer on a per-node presence
// channel. The channel names the node AND the rule that lets someone see it:
//
//   wgnode:<nodeId>:doc:<documentId>   a document or deck — `document:read`
//                                      (#7's DocumentPresenceAccess)
//   wgnode:<nodeId>:run:<runId>        a run — #142's run rule
//                                      (RunChannelAuthorizer: owner, or a
//                                      reader of the run's document)
//   wgnode:<nodeId>:graph:<personId>   anything else — the work-graph grant on
//                                      that person's activity
//   loop:<runId>                       the agent-loop lab — #142's run rule
//
// The rule part is what is checked, the node part only partitions. That is
// safe because a roster is per exact channel string: a stranger who names a
// real node with a rule they DO pass (their own document) lands on a channel
// nobody honest is on. To see the node's real viewers they must name the
// node's real document / run / person, and then they must pass its rule.
//
// Decisions are cached per (user, channel) for `ttlSec` here and in the cache
// Redis (`presence:wgnodeaccess:<user>|<channel>`) so a heartbeat that
// re-sends the presence entry, and the other replica, do not ask again.

import type { DocumentPresenceAccess } from './doc-presence-access';
import type { RunChannelAuthorizer, RunMetaKv } from '../pipeline-bridge/run-access';

type Ctx = { userId?: unknown; orgId?: unknown; isAdmin?: unknown } | null | undefined;

export const WORK_NODE_PRESENCE_PREFIX = 'wgnode:';
export const LOOP_PRESENCE_PREFIX = 'loop:';

const ID = '[A-Za-z0-9][A-Za-z0-9._@-]{0,127}';
const NODE_CHANNEL = new RegExp(`^${WORK_NODE_PRESENCE_PREFIX}(${ID}):(doc|run|graph):(${ID})$`);
const LOOP_CHANNEL = new RegExp(`^${LOOP_PRESENCE_PREFIX}(${ID})$`);

export type WorkNodeRule =
  | { kind: 'doc'; documentId: string }
  | { kind: 'run'; runId: string }
  | { kind: 'graph'; personId: string };

/**
 * The rule a node presence channel (`wgnode:…`, `loop:…`, or the raw
 * `presence:` form of either) is decided by. `undefined` when the channel is
 * not one of these; `null` when it is one but malformed (refused).
 */
export function workNodeRuleOf(channel: string): WorkNodeRule | null | undefined {
  const bare = channel.startsWith('presence:') ? channel.slice('presence:'.length) : channel;
  if (bare.startsWith(WORK_NODE_PRESENCE_PREFIX)) {
    const m = NODE_CHANNEL.exec(bare);
    if (!m) return null;
    const kind = m[2]; const id = m[3] as string;
    return kind === 'doc' ? { kind: 'doc', documentId: id } : kind === 'run' ? { kind: 'run', runId: id } : { kind: 'graph', personId: id };
  }
  if (bare.startsWith(LOOP_PRESENCE_PREFIX)) {
    const m = LOOP_CHANNEL.exec(bare);
    return m ? { kind: 'run', runId: m[1] as string } : null;
  }
  return undefined;
}

export interface WorkNodePresenceDeps {
  documents: () => DocumentPresenceAccess | null;
  runs: () => RunChannelAuthorizer | null;
  /**
   * The work-graph grant: does this socket hold an authorized stream of
   * `personId`'s activity? Null until the work graph is wired.
   */
  graph: ((ctx: Ctx, personId: string, clientId?: string) => boolean | Promise<boolean>) | null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export class WorkNodePresenceAccess {
  private readonly decisions = new Map<string, { allow: boolean; exp: number }>();
  /** Rule checks that went past both caches (for the heartbeat-cost measurement). */
  ruleChecks = 0;

  constructor(
    readonly deps: WorkNodePresenceDeps,
    private readonly kv: RunMetaKv | null = null,
    private readonly ttlSec = 60,
  ) {}

  private static key(userId: string, channel: string): string {
    return `${userId}|${channel.startsWith('presence:') ? channel.slice('presence:'.length) : channel}`;
  }

  allowedSync(ctx: Ctx, channel: string): boolean {
    const userId = str(ctx?.userId);
    if (!userId || !workNodeRuleOf(channel)) return false;
    const d = this.decisions.get(WorkNodePresenceAccess.key(userId, channel));
    return !!d && d.allow && d.exp > Date.now();
  }

  async authorize(ctx: Ctx, channel: string, clientId?: string): Promise<boolean> {
    const rule = workNodeRuleOf(channel);
    if (!rule) return false;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const key = WorkNodePresenceAccess.key(userId, channel);
    const local = this.decisions.get(key);
    if (local && local.exp > Date.now()) return local.allow;
    if (this.kv && this.kv.isReady !== false) {
      try {
        const raw = await this.kv.get(`presence:wgnodeaccess:${key}`);
        if (raw === '1' || raw === '0') {
          this.decisions.set(key, { allow: raw === '1', exp: Date.now() + this.ttlSec * 1000 });
          return raw === '1';
        }
      } catch { /* a slow or absent cache is a miss */ }
    }
    let allow: boolean;
    try {
      this.ruleChecks += 1;
      allow = await this.decide(ctx, rule, clientId);
    } catch {
      return false; // not remembered: the next attempt asks again
    }
    this.decisions.set(key, { allow, exp: Date.now() + this.ttlSec * 1000 });
    if (this.decisions.size > 20_000) {
      const oldest = this.decisions.keys().next().value;
      if (oldest !== undefined) this.decisions.delete(oldest);
    }
    this.kv?.set(`presence:wgnodeaccess:${key}`, allow ? '1' : '0', { EX: this.ttlSec }).catch(() => {});
    return allow;
  }

  private async decide(ctx: Ctx, rule: WorkNodeRule, clientId?: string): Promise<boolean> {
    if (rule.kind === 'doc') {
      const documents = this.deps.documents();
      return !!documents && await documents.authorize(ctx as any, rule.documentId);
    }
    if (rule.kind === 'run') {
      const runs = this.deps.runs();
      // `pending` (a run nobody knows yet) is a refusal here: presence is not held.
      return !!runs && (await runs.authorize(ctx as any, `pipeline:run:${rule.runId}`)).decision === 'allow';
    }
    // Your own activity is yours; anyone else's needs the work-graph grant.
    if (str(ctx?.userId) === rule.personId) return true;
    return !!this.deps.graph && await this.deps.graph(ctx, rule.personId, clientId);
  }
}

let active: WorkNodePresenceAccess | null = null;
export function setWorkNodePresenceAccess(a: WorkNodePresenceAccess | null): void {
  active = a;
}
export function getWorkNodePresenceAccess(): WorkNodePresenceAccess | null {
  return active;
}

/** Raw `subscribe` to `presence:wgnode:…` / `presence:loop:…`: only after this replica allowed it. Null when not refused. */
export function workNodePresenceChannelDenial(ctx: Ctx, channel: string): string | null {
  if (!channel.startsWith(`presence:${WORK_NODE_PRESENCE_PREFIX}`) && !channel.startsWith(`presence:${LOOP_PRESENCE_PREFIX}`)) return null;
  if (!active) return 'node presence is not available on this replica';
  return active.allowedSync(ctx, channel) ? null : 'a node presence channel is for people who may see the node; subscribe through the presence service';
}

/** Session restore: decide first so the synchronous check sees the answer. */
export async function preauthorizeWorkNodePresenceChannel(ctx: Ctx, channel: string): Promise<void> {
  if (!active || !workNodeRuleOf(channel)) return;
  try { await active.authorize(ctx, channel); } catch { /* the sync check refuses */ }
}
