// pipeline-bridge/pipeline-scope.ts
/**
 * Who may see which pipeline events (NFR #138).
 *
 * `pipeline:all` used to be a real channel every signed-in page subscribed
 * to, so every socket got every pipeline event of the deployment — other
 * people's run ids, step outputs and checkpoint contexts included — and the
 * fan-out cost was O(sockets × events).
 *
 * Now the firehose itself is for observers only (role `pipeline-observer`,
 * or a verified admin — never the SKIP_AUTH everyone-is-admin shortcut).
 * An ordinary client that asks for `pipeline:all` is subscribed to its own
 * viewer channel, `pipeline:viewer:<userId>`, which carries the events of
 * runs that person started. The frames still say `channel: 'pipeline:all'`,
 * so no client changes: the client asked for "all" and gets all it may see.
 *
 * Delivery is unchanged in kind: the bridge on every replica hears every
 * event (Redis relay / MQ cluster fan-out) and sends the viewer copy through
 * the same MessageRouter channel path as `pipeline:all` did.
 *
 * Run channels (`pipeline:run:<id>`) are authorized on subscribe, and the
 * owner map is shared through the cache Redis: see run-access.ts (#141/#142).
 */

import { skipAuthEnabled } from '../middleware/skip-auth-guard';

export const PIPELINE_ALL_CHANNEL = 'pipeline:all';
export const PIPELINE_VIEWER_PREFIX = 'pipeline:viewer:';
export const PIPELINE_OBSERVER_ROLE = 'pipeline-observer';

export function pipelineViewerChannel(userId: string): string {
  return `${PIPELINE_VIEWER_PREFIX}${userId}`;
}

interface ScopeUserContext {
  userId?: string | null;
  isAdmin?: boolean;
  roles?: string[];
  [key: string]: any;
}

/**
 * May this person subscribe to the unfiltered `pipeline:all` firehose?
 * The observer role, or a verified admin. Under SKIP_AUTH every socket is
 * `isAdmin: true`, so that flag counts only with real auth in force.
 */
export function mayObservePipelineFirehose(ctx: ScopeUserContext | null | undefined): boolean {
  if (!ctx) return false;
  if (Array.isArray(ctx.roles) && ctx.roles.includes(PIPELINE_OBSERVER_ROLE)) return true;
  return ctx.isAdmin === true && !skipAuthEnabled();
}

/**
 * For raw channel subscriptions (the generic `subscribe` service, a session
 * restore): why this pipeline channel is refused, or null when it is not.
 * Only the firehose and viewer channels are gated here; run channels keep
 * their existing rules.
 */
export function pipelineChannelDenial(ctx: ScopeUserContext | null | undefined, channel: string): string | null {
  if (channel === PIPELINE_ALL_CHANNEL) {
    return mayObservePipelineFirehose(ctx) ? null : 'pipeline:all is for pipeline observers; subscribe through the pipeline service';
  }
  if (channel.startsWith(PIPELINE_VIEWER_PREFIX)) {
    const owner = channel.slice(PIPELINE_VIEWER_PREFIX.length);
    return ctx?.userId && owner === ctx.userId ? null : 'a pipeline viewer channel belongs to its viewer';
  }
  return null;
}

/**
 * Remembers who started each run, learned from `pipeline.run.started`
 * (`triggeredBy.userId`), so the run's later events — which carry only the
 * run id — reach that person's viewer channel. Bounded; oldest runs go first.
 *
 * Events that name their actor directly (the deck-revise phases carry
 * `userId`) resolve without the map. An event whose run this replica never
 * saw start (the replica booted mid-run) resolves to nobody: it still reaches
 * the run's own channel, never someone else's viewer channel.
 */
export class RunOwnerIndex {
  private readonly owners = new Map<string, string>();

  constructor(private readonly capacity = 10_000) {}

  observe(eventType: string, payload: Record<string, any>): void {
    if (eventType !== 'pipeline.run.started') return;
    const runId = payload?.runId;
    const owner = payload?.triggeredBy?.userId;
    if (typeof runId !== 'string' || !runId || typeof owner !== 'string' || !owner) return;
    this.owners.delete(runId);
    this.owners.set(runId, owner);
    if (this.owners.size > this.capacity) {
      const oldest = this.owners.keys().next().value;
      if (oldest !== undefined) this.owners.delete(oldest);
    }
  }

  ownerOf(payload: Record<string, any>): string | null {
    const runId = payload?.runId;
    if (typeof runId === 'string' && this.owners.has(runId)) return this.owners.get(runId)!;
    const triggeredBy = payload?.triggeredBy?.userId;
    if (typeof triggeredBy === 'string' && triggeredBy) return triggeredBy;
    const actor = payload?.userId;
    if (typeof actor === 'string' && actor) return actor;
    return null;
  }

  get size(): number {
    return this.owners.size;
  }
}
