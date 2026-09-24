// pipeline-bridge/run-access.ts
/**
 * Who a pipeline run belongs to, shared across replicas (NFR #141), and who
 * may subscribe to its channel (NFR #142) or see its approvals (NFR #140).
 *
 * #138 routed a run's events to its owner's viewer channel from an owner map
 * held in one replica's memory: a replica that booted mid-run, or one that
 * never heard the run start, delivered the rest of that run to nobody. The
 * owner (with the pipeline, the target document and the approvers) now goes
 * to the cache Redis under `pipeline:runmeta:<runId>` when the run starts,
 * with a TTL, and any replica reads it back on a local miss.
 *
 * `pipeline:run:<id>` used to be open to any socket that knew the id, and it
 * carries step outputs and checkpoint contexts. A subscribe is allowed for
 * the run's owner, a reader of the run's target document (platform's
 * `document:read` policy, asked through `/internal/pipeline-access/authorize`
 * and cached for a minute in the cache Redis), and a pipeline observer. A run
 * no one here or on the platform knows yet is held until its start event
 * names an owner, then decided — nothing is delivered to it meanwhile.
 *
 * Approval frames go to the approvers the request names (users by id, roles
 * by role channel) and the run's owner, each on a per-viewer channel sent
 * with `channel: 'pipeline:approvals'` on the wire, like #138's viewer copy.
 */

import { mayObservePipelineFirehose } from './pipeline-scope';

export const RUN_CHANNEL_PREFIX = 'pipeline:run:';
export const DECK_REVISE_PREFIX = 'deck-revise:';
export const PIPELINE_APPROVALS_CHANNEL = 'pipeline:approvals';
export const APPROVALS_VIEWER_PREFIX = 'pipeline:approvals:viewer:';
export const APPROVALS_ROLE_PREFIX = 'pipeline:approvals:role:';

export const approvalsViewerChannel = (userId: string) => `${APPROVALS_VIEWER_PREFIX}${userId}`;
export const approvalsRoleChannel = (role: string) => `${APPROVALS_ROLE_PREFIX}${role}`;

export interface RunMeta {
  ownerId?: string;
  pipelineId?: string;
  documentId?: string;
  approverUsers?: string[];
  approverRoles?: string[];
}

/** The subset of a node-redis client used here. */
export interface RunMetaKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, opts: { EX: number }): Promise<unknown>;
  isReady?: boolean;
}

interface Ctx {
  userId?: string | null;
  orgId?: string | null;
  roles?: string[];
  isAdmin?: boolean;
  [key: string]: any;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const runMetaKey = (runId: string) => `pipeline:runmeta:${runId}`;

function approversOf(payload: Record<string, any>): Pick<RunMeta, 'approverUsers' | 'approverRoles'> | null {
  if (!Array.isArray(payload?.approvers)) return null;
  const users: string[] = [];
  const roles: string[] = [];
  for (const a of payload.approvers) {
    if (typeof a === 'string') { users.push(a); continue; }
    const value = str(a?.value) ?? str(a?.userId);
    if (!value) continue;
    (a?.type === 'role' ? roles : users).push(value);
  }
  return { approverUsers: users, approverRoles: roles };
}

/**
 * Run id → RunMeta: a bounded local map in front of the shared cache Redis.
 * Every replica hears every pipeline event, so each learns a run's start
 * locally; the Redis copy is what a replica that missed it (booted mid-run,
 * restarted) reads back.
 */
export class RunMetaStore {
  private readonly local = new Map<string, RunMeta>();
  private readonly misses = new Map<string, number>();

  constructor(
    private readonly kv: RunMetaKv | null = null,
    private readonly ttlSec = 7 * 24 * 3600,
    private readonly capacity = 10_000,
    private readonly missTtlMs = 15_000,
  ) {}

  get shared(): boolean {
    return !!this.kv;
  }

  getLocal(runId: string): RunMeta | undefined {
    return this.local.get(runId);
  }

  /** Local, then the cache Redis; a recent miss is not asked again for a few seconds. */
  async get(runId: string): Promise<RunMeta | null> {
    const hit = this.local.get(runId);
    if (hit) return hit;
    if (!this.kv || this.kv.isReady === false) return null;
    const missAt = this.misses.get(runId);
    if (missAt !== undefined && Date.now() - missAt < this.missTtlMs) return null;
    try {
      const raw = await this.kv.get(runMetaKey(runId));
      if (!raw) { this._miss(runId); return null; }
      const meta = JSON.parse(raw) as RunMeta;
      this._setLocal(runId, { ...meta, ...(this.local.get(runId) ?? {}) });
      return this.local.get(runId)!;
    } catch {
      return null;
    }
  }

  /** Merge what is now known about a run; written through to Redis. */
  remember(runId: string, patch: RunMeta): RunMeta {
    const merged: RunMeta = { ...(this.local.get(runId) ?? {}) };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (merged as any)[k] = v;
    this._setLocal(runId, merged);
    this.misses.delete(runId);
    if (this.kv && this.kv.isReady !== false) {
      this.kv.set(runMetaKey(runId), JSON.stringify(merged), { EX: this.ttlSec }).catch(() => {});
    }
    return merged;
  }

  /** What a pipeline event says about its run. Returns the updated meta, or null when it said nothing new. */
  observe(eventType: string, payload: Record<string, any>): RunMeta | null {
    const runId = str(payload?.runId);
    if (!runId) return null;
    if (eventType === 'pipeline.run.started') {
      const trigger = payload?.triggeredBy ?? {};
      return this.remember(runId, {
        ownerId: str(trigger.userId),
        pipelineId: str(payload.pipelineId),
        documentId: str(trigger.payload?.documentId) ?? str(payload.documentId),
      });
    }
    if (eventType === 'pipeline.approval.requested') {
      const approvers = approversOf(payload);
      return approvers ? this.remember(runId, approvers) : null;
    }
    return null;
  }

  private _setLocal(runId: string, meta: RunMeta): void {
    this.local.delete(runId);
    this.local.set(runId, meta);
    if (this.local.size > this.capacity) {
      const oldest = this.local.keys().next().value;
      if (oldest !== undefined) this.local.delete(oldest);
    }
  }

  private _miss(runId: string): void {
    this.misses.set(runId, Date.now());
    if (this.misses.size > this.capacity) {
      const oldest = this.misses.keys().next().value;
      if (oldest !== undefined) this.misses.delete(oldest);
    }
  }
}

/** Who else gets a run's event on a viewer channel: owner by meta, else what the event itself names. */
export function ownerOfEvent(meta: RunMeta | null | undefined, payload: Record<string, any>): string | null {
  // NFR #170: platform-api puts the run's owner on every progress event
  // (`runOwnerId`), so a replica that takes a step off the MQ queue before the
  // start's owner record is written still knows whose viewer copy it is.
  return str(meta?.ownerId) ?? str(payload?.triggeredBy?.userId) ?? str(payload?.runOwnerId) ?? str(payload?.userId) ?? null;
}

/** The approval frame's audience: the run's owner, the named approvers, and whoever recorded a decision. */
export function approvalAudience(meta: RunMeta | null | undefined, payload: Record<string, any>): { users: string[]; roles: string[] } {
  const users = new Set<string>();
  const roles = new Set<string>();
  const owner = ownerOfEvent(meta, {});
  if (owner) users.add(owner);
  const named = approversOf(payload) ?? { approverUsers: meta?.approverUsers ?? [], approverRoles: meta?.approverRoles ?? [] };
  for (const u of named.approverUsers ?? []) users.add(u);
  for (const r of named.approverRoles ?? []) roles.add(r);
  const recorder = str(payload?.userId);
  if (recorder) users.add(recorder);
  return { users: [...users], roles: [...roles] };
}

/** A work graph a socket has open (NFR #172): whose, which day, which timezone. */
export interface RunGraphScope { personId: string; day: string; timezone: string }

export interface PlatformRunAccess {
  authorize(body: { organizationId: string; userId: string; runId?: string; documentId?: string; graphs?: RunGraphScope[] }): Promise<{ allow: boolean; ownerId?: string; documentId?: string; reason?: string }>;
}

export type RunAccessDecision =
  | { decision: 'allow'; via: string }
  | { decision: 'deny'; reason: string }
  | { decision: 'pending'; runId: string };

/**
 * Subscribe-time authorization for `pipeline:run:<id>` (NFR #142).
 * Decisions for non-owners are cached per (user, channel) for `decisionTtlSec`
 * locally, and allows also in the cache Redis, so a page that re-subscribes
 * does not ask the platform each time. Refusals stay local so a grant change
 * can drop them (NFR #196).
 */
export class RunChannelAuthorizer {
  private readonly decisions = new Map<string, { allow: boolean; exp: number }>();

  constructor(
    private readonly store: RunMetaStore,
    private readonly platform: PlatformRunAccess | null,
    private readonly kv: RunMetaKv | null = null,
    private readonly decisionTtlSec = 60,
  ) {}

  /** A decision already made here, for the synchronous raw-subscribe / restore check. */
  allowedSync(ctx: Ctx | null | undefined, channel: string): boolean {
    if (mayObservePipelineFirehose(ctx)) return true;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const runId = channel.startsWith(RUN_CHANNEL_PREFIX) ? channel.slice(RUN_CHANNEL_PREFIX.length) : '';
    if (runId && this.store.getLocal(runId)?.ownerId === userId) return true;
    const d = this.decisions.get(`${userId}|${channel}`);
    return !!d && d.allow && d.exp > Date.now();
  }

  async authorize(ctx: Ctx | null | undefined, channel: string, clientId?: string): Promise<RunAccessDecision> {
    if (!channel.startsWith(RUN_CHANNEL_PREFIX)) return { decision: 'allow', via: 'not a run channel' };
    if (mayObservePipelineFirehose(ctx)) return { decision: 'allow', via: 'observer' };
    const userId = str(ctx?.userId);
    if (!userId) return { decision: 'deny', reason: 'a pipeline run channel needs a signed-in user' };
    const rest = channel.slice(RUN_CHANNEL_PREFIX.length);
    const deckDocument = rest.startsWith(DECK_REVISE_PREFIX) ? rest.slice(DECK_REVISE_PREFIX.length) : null;

    let meta: RunMeta | null = null;
    if (!deckDocument) {
      meta = await this.store.get(rest);
      if (meta?.ownerId === userId) return { decision: 'allow', via: 'owner' };
    }

    const key = `${userId}|${channel}`;
    const cached = await this._cached(key);
    if (cached !== null) return cached ? { decision: 'allow', via: 'cached' } : { decision: 'deny', reason: 'not the run owner or a reader of its document' };

    if (!this.platform) {
      return meta || deckDocument ? { decision: 'deny', reason: 'not the run owner' } : { decision: 'pending', runId: rest };
    }
    const orgId = str(ctx?.orgId) ?? 'default';
    // NFR #172: the work graph this socket has open. The platform then also
    // allows a run the owner's graph shows this user — the graph's own
    // decision, so a run node you can see is a run you get live, and the
    // graph and this rule cannot drift apart.
    const graphs = !deckDocument && clientId && graphScopeProvider ? graphScopeProvider(clientId).slice(0, 4) : [];
    let answer;
    try {
      answer = await this.platform.authorize(deckDocument
        ? { organizationId: orgId, userId, documentId: deckDocument }
        : { organizationId: orgId, userId, runId: rest, ...(meta?.documentId ? { documentId: meta.documentId } : {}), ...(graphs.length ? { graphs } : {}) });
    } catch {
      return { decision: 'deny', reason: 'run access could not be checked' };
    }
    if (!deckDocument && answer.ownerId) this.store.remember(rest, { ownerId: answer.ownerId, ...(answer.documentId ? { documentId: answer.documentId } : {}) });
    // Nobody knows this run yet (subscribed before its start event reached
    // this replica, or an id that only exists on the client): hold it.
    if (!answer.allow && !deckDocument && !meta && !answer.ownerId && !answer.documentId) return { decision: 'pending', runId: rest };
    this._remember(key, answer.allow);
    return answer.allow
      ? { decision: 'allow', via: (answer as { via?: string }).via === 'work-graph' ? 'work graph' : 'document reader' }
      : { decision: 'deny', reason: 'not the run owner, a reader of its document, or shown it by a work graph' };
  }

  /**
   * Loop 29c / NFR #176: may this socket ACT on a run it names in a frame
   * (getRun / getHistory / cancel / resume / breakpoint / approval)? The
   * subscribe rule above decides `read`; changing a run's course is the
   * owner's (`owner`); an approval is the owner's, a named approver's, or a
   * reader's of the run's document (`approve` — the approver allowlist still
   * applies on top). Observers (firehose) pass. A run nobody knows is refused.
   */
  async mayActOnRun(ctx: Ctx | null | undefined, runId: string, kind: 'read' | 'owner' | 'approve', clientId?: string): Promise<boolean> {
    if (!runId) return false;
    if (mayObservePipelineFirehose(ctx)) return true;
    const userId = str(ctx?.userId);
    if (!userId) return false;
    const channel = `${RUN_CHANNEL_PREFIX}${runId}`;
    const before = await this.store.get(runId);
    if (before?.ownerId === userId) return true;
    if (kind === 'approve' && (before?.approverUsers ?? []).includes(userId)) return true;
    const decision = await this.authorize(ctx, channel, clientId);
    if (decision.decision !== 'allow') return false;
    if (kind === 'read' || kind === 'approve') return true;
    // `authorize` records the owner the platform reported; a document reader is not it.
    return (await this.store.get(runId))?.ownerId === userId;
  }

  private async _cached(key: string): Promise<boolean | null> {
    const local = this.decisions.get(key);
    if (local && local.exp > Date.now()) return local.allow;
    if (!this.kv || this.kv.isReady === false) return null;
    try {
      // NFR #196: only an allow is shared; a refusal is this replica's own,
      // so an access signal can take it back (`forgetRefusals`).
      const raw = await this.kv.get(`pipeline:runaccess:${key}`);
      if (raw === '1') {
        this.decisions.set(key, { allow: true, exp: Date.now() + this.decisionTtlSec * 1000 });
        return true;
      }
    } catch { /* a slow or absent cache is a miss */ }
    return null;
  }

  private _remember(key: string, allow: boolean): void {
    this.decisions.set(key, { allow, exp: Date.now() + this.decisionTtlSec * 1000 });
    if (this.decisions.size > 20_000) {
      const oldest = this.decisions.keys().next().value;
      if (oldest !== undefined) this.decisions.delete(oldest);
    }
    if (allow) this.kv?.set(`pipeline:runaccess:${key}`, '1', { EX: this.decisionTtlSec }).catch(() => {});
  }

  /**
   * NFR #196: a sharing grant changed (the platform's `work-graph.access.changed`
   * signal, heard by every replica). A run it newly shows was refused a moment
   * ago; drop the refusals so the next subscribe asks again instead of waiting
   * out the minute. Allows stay: a revocation is bounded by their TTL, as before.
   */
  forgetRefusals(): number {
    let dropped = 0;
    for (const [key, d] of this.decisions) {
      if (!d.allow) { this.decisions.delete(key); dropped += 1; }
    }
    return dropped;
  }
}

/**
 * The raw-subscribe / session-restore half (synchronous): scoped approval
 * channels belong to their viewer or role; run channels need a decision this
 * replica already made (the pipeline service's subscribe, or a restore's
 * pre-authorization). Null when not refused.
 */
let activeAuthorizer: RunChannelAuthorizer | null = null;
let graphScopeProvider: ((clientId: string) => RunGraphScope[]) | null = null;
/** NFR #172: which work graph a socket has open (the work-graph service's authorized stream). */
export function setRunGraphScopes(provider: ((clientId: string) => RunGraphScope[]) | null): void {
  graphScopeProvider = provider;
}
export function setRunChannelAuthorizer(a: RunChannelAuthorizer | null): void {
  activeAuthorizer = a;
}
export function getRunChannelAuthorizer(): RunChannelAuthorizer | null {
  return activeAuthorizer;
}

export function scopedPipelineChannelDenial(ctx: Ctx | null | undefined, channel: string): string | null {
  if (channel === PIPELINE_APPROVALS_CHANNEL) {
    return mayObservePipelineFirehose(ctx) ? null : 'pipeline:approvals is for pipeline observers; subscribe through the pipeline service';
  }
  if (channel.startsWith(APPROVALS_VIEWER_PREFIX)) {
    return ctx?.userId && channel.slice(APPROVALS_VIEWER_PREFIX.length) === ctx.userId ? null : 'an approvals viewer channel belongs to its viewer';
  }
  if (channel.startsWith(APPROVALS_ROLE_PREFIX)) {
    const role = channel.slice(APPROVALS_ROLE_PREFIX.length);
    return Array.isArray(ctx?.roles) && ctx!.roles!.includes(role) ? null : 'an approvals role channel belongs to that role';
  }
  if (channel.startsWith(RUN_CHANNEL_PREFIX) && activeAuthorizer) {
    return activeAuthorizer.allowedSync(ctx, channel) ? null : 'a pipeline run channel is for its owner and readers of its document; subscribe through the pipeline service';
  }
  return null;
}

/** Session restore: decide run channels asynchronously first so the synchronous check sees the answer. */
export async function preauthorizePipelineChannel(ctx: Ctx | null | undefined, channel: string): Promise<void> {
  if (!activeAuthorizer || !channel.startsWith(RUN_CHANNEL_PREFIX)) return;
  try { await activeAuthorizer.authorize(ctx, channel); } catch { /* the sync check refuses */ }
}
