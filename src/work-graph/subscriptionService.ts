import type {
  WorkGraphDeltaOperation,
  WorkGraphQueryScope,
  WorkGraphStreamMessage,
} from '@connorhoehn/realtime-modules/work-graph';

import {
  WORK_GRAPH_REPLAY_MAX_AGE_MS,
  WorkGraphCursorCodec,
  WorkGraphCursorError,
} from './signedCursor';

const MAX_REPLAY_BATCHES = 1_000;
const MAX_DELTA_OPERATIONS = 200;
const MAX_DELTA_BYTES = 256 * 1_024;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_TIMEZONE_LENGTH = 64;

export type WorkGraphInvalidationReason =
  | 'policy-changed'
  | 'sharing-paused'
  | 'sharing-stopped'
  | 'sharing-expired'
  | 'cursor-expired'
  | 'source-authorization-unavailable';

export interface AuthenticatedWorkGraphViewer {
  viewerId: string;
  organizationId: string;
  /** Server-resolved memberships; never accepted from the subscribe frame. */
  conversationIds: readonly string[];
}

export interface WorkGraphAccessDecision {
  decision: 'allow' | 'deny' | 'unavailable';
  policyRevision: string;
  grantState: 'active' | 'paused' | 'stopped' | 'expired' | 'missing';
  /** Effective grant boundary. TTL deletion is not used as authorization. */
  expiresAt?: string;
}

export interface WorkGraphAuthorization {
  authorize(
    viewer: AuthenticatedWorkGraphViewer,
    query: Omit<WorkGraphQueryScope, 'organizationId' | 'viewerId' | 'policyRevision'>,
  ): Promise<WorkGraphAccessDecision>;
}

export interface StoredWorkGraphDeltaBatch {
  previousWatermark: number;
  watermark: number;
  policyRevision: string;
  operations: WorkGraphDeltaOperation[];
  committedAt: string;
}

export type WorkGraphLiveEvent =
  | { kind: 'delta'; batch: StoredWorkGraphDeltaBatch }
  | { kind: 'invalidate'; reason: WorkGraphInvalidationReason };

export interface WorkGraphLiveSubscription {
  /** Mutations through this watermark are supplied by replay. Later ones are live. */
  barrierWatermark: number;
  close(): void | Promise<void>;
}

export interface WorkGraphReplayResult {
  batches: StoredWorkGraphDeltaBatch[];
  /** False means retention/compaction prevents a contiguous replay. */
  complete: boolean;
}

/**
 * The durable adapter must atomically establish a live listener and return a
 * barrier. That is the snapshot-subscribe race seam: replay covers
 * `(cursorWatermark, barrierWatermark]`; the listener covers everything after.
 */
export interface WorkGraphReplaySource {
  openLive(
    scope: WorkGraphQueryScope,
    afterWatermark: number,
    onEvent: (event: WorkGraphLiveEvent) => void,
  ): Promise<WorkGraphLiveSubscription>;
  replay(
    scope: WorkGraphQueryScope,
    request: { afterWatermark: number; throughWatermark: number; since: string; limit: number },
  ): Promise<WorkGraphReplayResult>;
}

export interface WorkGraphSocketTransport {
  send(clientId: string, frame: WorkGraphOutboundFrame): void | Promise<void>;
}

export type WorkGraphOutboundFrame =
  | { type: 'work-graph'; action: 'stream'; payload: WorkGraphStreamMessage }
  | { type: 'error'; service: 'work-graph'; code: string; message: string; timestamp: string };

export interface WorkGraphSubscribeFrame {
  personId: string;
  day: string;
  timezone: string;
  cursor: string;
  subscriptionGeneration: string;
}

export interface WorkGraphSubscriptionServiceOptions {
  cursorCodec: WorkGraphCursorCodec;
  resolveViewer(clientId: string): AuthenticatedWorkGraphViewer | null | Promise<AuthenticatedWorkGraphViewer | null>;
  authorization: WorkGraphAuthorization;
  source: WorkGraphReplaySource;
  transport: WorkGraphSocketTransport;
  enabled?: boolean;
  now?: () => number;
  logger?: {
    warn(message: string, fields?: Record<string, unknown>): void;
    error(message: string, fields?: Record<string, unknown>): void;
  };
}

type SubscriptionPhase = 'opening' | 'replaying' | 'active' | 'closed';

interface ActiveSubscription {
  clientId: string;
  generation: string;
  viewer: AuthenticatedWorkGraphViewer;
  query: Omit<WorkGraphQueryScope, 'organizationId' | 'viewerId' | 'policyRevision'>;
  scope: WorkGraphQueryScope;
  watermark: number;
  phase: SubscriptionPhase;
  live?: WorkGraphLiveSubscription;
  buffered: WorkGraphLiveEvent[];
  chain: Promise<void>;
}

function validString(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function validSubscribeFrame(value: unknown): value is WorkGraphSubscribeFrame {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  return validString(frame.personId, MAX_IDENTIFIER_LENGTH)
    && validString(frame.day, 10)
    && /^\d{4}-\d{2}-\d{2}$/.test(frame.day)
    && validString(frame.timezone, MAX_TIMEZONE_LENGTH)
    && validString(frame.cursor, 8 * 1_024)
    && validString(frame.subscriptionGeneration, MAX_IDENTIFIER_LENGTH);
}

function isExpired(expiresAt: string | undefined, now: number): boolean {
  return expiresAt !== undefined && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now);
}

function denyReason(decision: WorkGraphAccessDecision, now: number): WorkGraphInvalidationReason {
  if (decision.decision === 'unavailable') return 'source-authorization-unavailable';
  if (decision.grantState === 'paused') return 'sharing-paused';
  if (decision.grantState === 'stopped' || decision.grantState === 'missing') return 'sharing-stopped';
  if (decision.grantState === 'expired' || isExpired(decision.expiresAt, now)) return 'sharing-expired';
  return 'policy-changed';
}

function sameScope(left: WorkGraphQueryScope, right: Partial<WorkGraphQueryScope>): boolean {
  return (right.organizationId === undefined || left.organizationId === right.organizationId)
    && (right.viewerId === undefined || left.viewerId === right.viewerId)
    && (right.personId === undefined || left.personId === right.personId)
    && (right.day === undefined || left.day === right.day)
    && (right.timezone === undefined || left.timezone === right.timezone);
}

/**
 * Authenticated WebSocket application service for one viewer graph per client.
 *
 * Server integration: register this instance as service `work-graph` and call
 * `handleAction(clientId, action, data)`. Inbound frames therefore use the
 * gateway-native `{service:'work-graph', action:'subscribe'|'unsubscribe', …}`
 * envelope. Outbound frames are always
 * `{type:'work-graph', action:'stream', payload:<WorkGraphStreamMessage>}`.
 */
export class WorkGraphSubscriptionService {
  private readonly activeByClient = new Map<string, ActiveSubscription>();
  private readonly now: () => number;
  private enabled: boolean;

  constructor(private readonly options: WorkGraphSubscriptionServiceOptions) {
    this.now = options.now ?? Date.now;
    this.enabled = options.enabled ?? false;
  }

  async handleAction(clientId: string, action: string, data: unknown): Promise<void> {
    if (action === 'subscribe') {
      if (!validSubscribeFrame(data)) {
        await this.sendError(clientId, 'WORK_GRAPH_INVALID_SUBSCRIPTION', 'Invalid work graph subscription.');
        return;
      }
      await this.subscribe(clientId, data);
      return;
    }
    if (action === 'unsubscribe') {
      const generation = data !== null && typeof data === 'object'
        ? (data as Record<string, unknown>).subscriptionGeneration
        : undefined;
      if (!validString(generation, MAX_IDENTIFIER_LENGTH)) {
        await this.sendError(clientId, 'WORK_GRAPH_INVALID_SUBSCRIPTION', 'Invalid work graph subscription.');
        return;
      }
      await this.unsubscribe(clientId, generation);
      return;
    }
    await this.sendError(clientId, 'WORK_GRAPH_UNKNOWN_ACTION', 'Unknown work graph action.');
  }

  async subscribe(clientId: string, frame: WorkGraphSubscribeFrame): Promise<void> {
    if (!this.enabled) {
      await this.sendError(clientId, 'WORK_GRAPH_DISABLED', 'Work graph is unavailable.');
      return;
    }
    const viewer = await this.options.resolveViewer(clientId);
    if (!viewer || !validString(viewer.viewerId, MAX_IDENTIFIER_LENGTH)
      || !validString(viewer.organizationId, MAX_IDENTIFIER_LENGTH)) {
      await this.sendError(clientId, 'WORK_GRAPH_UNAUTHENTICATED', 'Authentication required.');
      return;
    }
    const query = { personId: frame.personId, day: frame.day, timezone: frame.timezone };
    const access = await this.options.authorization.authorize(viewer, query);
    const now = this.now();
    if (access.decision !== 'allow' || access.grantState !== 'active' || isExpired(access.expiresAt, now)) {
      await this.sendInvalidation(clientId, frame.subscriptionGeneration, denyReason(access, now));
      return;
    }
    const scope: WorkGraphQueryScope = {
      organizationId: viewer.organizationId,
      viewerId: viewer.viewerId,
      ...query,
      policyRevision: access.policyRevision,
    };

    let claims;
    try {
      claims = this.options.cursorCodec.verify(frame.cursor, scope);
    } catch (error) {
      const reason = error instanceof WorkGraphCursorError && error.reason === 'expired'
        ? 'cursor-expired'
        : null;
      if (reason) await this.sendInvalidation(clientId, frame.subscriptionGeneration, reason);
      else await this.sendError(clientId, 'WORK_GRAPH_INVALID_CURSOR', 'Invalid work graph cursor.');
      return;
    }

    await this.closeClientSubscription(clientId);
    const state: ActiveSubscription = {
      clientId,
      generation: frame.subscriptionGeneration,
      viewer,
      query,
      scope,
      watermark: claims.watermark,
      phase: 'opening',
      buffered: [],
      chain: Promise.resolve(),
    };
    this.activeByClient.set(clientId, state);

    try {
      const live = await this.options.source.openLive(scope, claims.watermark, (event) => {
        if (!this.isCurrent(state)) return;
        if (state.phase !== 'active') {
          state.buffered.push(event);
          return;
        }
        state.chain = state.chain
          .then(() => this.handleLiveEvent(state, event))
          .catch((error: unknown) => this.failClosed(state, error));
      });
      if (!this.isCurrent(state)) {
        await Promise.resolve(live.close());
        return;
      }
      state.live = live;
      state.phase = 'replaying';
      if (!Number.isSafeInteger(live.barrierWatermark) || live.barrierWatermark < claims.watermark) {
        await this.resetAndClose(state, 'replay-unavailable');
        return;
      }

      const replay = await this.options.source.replay(scope, {
        afterWatermark: claims.watermark,
        throughWatermark: live.barrierWatermark,
        since: new Date(now - WORK_GRAPH_REPLAY_MAX_AGE_MS).toISOString(),
        // Request one extra so the adapter cannot silently truncate at 1,000.
        limit: MAX_REPLAY_BATCHES + 1,
      });
      if (!this.isCurrent(state)) return;
      if (!replay.complete || replay.batches.length > MAX_REPLAY_BATCHES) {
        await this.resetAndClose(state, 'replay-unavailable');
        return;
      }

      for (const batch of replay.batches) {
        if (batch.watermark > live.barrierWatermark || !(await this.deliverBatch(state, batch))) return;
      }
      if (state.watermark !== live.barrierWatermark) {
        await this.resetAndClose(state, 'gap');
        return;
      }

      while (state.buffered.length > 0 && this.isCurrent(state)) {
        const event = state.buffered.shift();
        if (event) await this.handleLiveEvent(state, event);
      }
      if (this.isCurrent(state)) state.phase = 'active';
    } catch (error) {
      await this.failClosed(state, error);
    }
  }

  async unsubscribe(clientId: string, generation: string): Promise<void> {
    const state = this.activeByClient.get(clientId);
    if (!state || state.generation !== generation) return;
    await this.close(state);
  }

  async onClientDisconnect(clientId: string): Promise<void> {
    await this.closeClientSubscription(clientId);
  }

  /** Kill switch: invalidate all visible graphs before closing their feeds. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) await this.invalidateMatching({}, 'policy-changed');
  }

  /**
   * Called after the durable policy/grant/source-ACL revision is committed.
   * Matching subscriptions are invalidated synchronously; late feed callbacks
   * cannot send because close() removes the generation fence first.
   */
  async invalidateMatching(
    scope: Partial<Pick<WorkGraphQueryScope, 'organizationId' | 'viewerId' | 'personId' | 'day' | 'timezone'>>,
    reason: WorkGraphInvalidationReason,
  ): Promise<void> {
    const matches = [...this.activeByClient.values()].filter((state) => sameScope(state.scope, scope));
    await Promise.all(matches.map((state) => this.invalidateAndClose(state, reason)));
  }

  /**
   * Periodic safety net for policy changes that do not coincide with a graph
   * mutation. The platform remains the decision point; this only closes stale
   * generations promptly when a grant, membership, or source ACL is revoked.
   */
  async revalidateAll(): Promise<void> {
    await Promise.all([...this.activeByClient.values()].map(async (state) => {
      if (!this.isCurrent(state)) return;
      let access: WorkGraphAccessDecision;
      try {
        access = await this.options.authorization.authorize(state.viewer, state.query);
      } catch {
        await this.invalidateAndClose(state, 'source-authorization-unavailable');
        return;
      }
      if (!this.isCurrent(state)) return;
      const now = this.now();
      if (access.decision !== 'allow' || access.grantState !== 'active' || isExpired(access.expiresAt, now)) {
        await this.invalidateAndClose(state, denyReason(access, now));
      } else if (access.policyRevision !== state.scope.policyRevision) {
        await this.invalidateAndClose(state, 'policy-changed');
      }
    }));
  }

  getStats(): { activeSubscriptions: number; enabled: boolean } {
    return { activeSubscriptions: this.activeByClient.size, enabled: this.enabled };
  }

  private isCurrent(state: ActiveSubscription): boolean {
    return state.phase !== 'closed'
      && this.activeByClient.get(state.clientId) === state;
  }

  private async handleLiveEvent(state: ActiveSubscription, event: WorkGraphLiveEvent): Promise<void> {
    if (!this.isCurrent(state)) return;
    if (event.kind === 'invalidate') {
      await this.invalidateAndClose(state, event.reason);
      return;
    }
    await this.deliverBatch(state, event.batch);
  }

  private async deliverBatch(state: ActiveSubscription, batch: StoredWorkGraphDeltaBatch): Promise<boolean> {
    if (!this.isCurrent(state)) return false;
    if (!this.validBatch(batch)) {
      await this.resetAndClose(state, 'replay-unavailable');
      return false;
    }
    if (batch.watermark <= state.watermark) return true;
    if (batch.previousWatermark !== state.watermark) {
      await this.resetAndClose(state, 'gap');
      return false;
    }

    // Re-evaluate grant, membership and source ACL immediately before every
    // browser delivery. A valid historic event never outranks a newer denial.
    const access = await this.options.authorization.authorize(state.viewer, state.query);
    const now = this.now();
    if (!this.isCurrent(state)) return false;
    if (access.decision !== 'allow' || access.grantState !== 'active' || isExpired(access.expiresAt, now)) {
      await this.invalidateAndClose(state, denyReason(access, now));
      return false;
    }
    if (access.policyRevision !== state.scope.policyRevision
      || batch.policyRevision !== state.scope.policyRevision) {
      await this.invalidateAndClose(state, 'policy-changed');
      return false;
    }

    const cursor = this.options.cursorCodec.issue({
      scope: state.scope,
      watermark: batch.watermark,
      subscriptionGeneration: state.generation,
    });
    const message: WorkGraphStreamMessage = {
      kind: 'delta',
      batch: {
        schemaVersion: 1,
        subscriptionGeneration: state.generation,
        previousWatermark: batch.previousWatermark,
        watermark: batch.watermark,
        cursor,
        policyRevision: state.scope.policyRevision,
        operations: batch.operations,
      },
    };
    if (!this.isCurrent(state)) return false;
    await this.options.transport.send(state.clientId, { type: 'work-graph', action: 'stream', payload: message });
    if (!this.isCurrent(state)) return false;
    state.watermark = batch.watermark;
    return true;
  }

  private validBatch(batch: StoredWorkGraphDeltaBatch): boolean {
    return Number.isSafeInteger(batch.previousWatermark)
      && Number.isSafeInteger(batch.watermark)
      && batch.previousWatermark >= 0
      && batch.watermark > batch.previousWatermark
      && validString(batch.policyRevision, MAX_IDENTIFIER_LENGTH)
      && Array.isArray(batch.operations)
      && batch.operations.length <= MAX_DELTA_OPERATIONS
      && Buffer.byteLength(JSON.stringify(batch.operations), 'utf8') <= MAX_DELTA_BYTES
      && Number.isFinite(Date.parse(batch.committedAt))
      && Date.parse(batch.committedAt) >= this.now() - WORK_GRAPH_REPLAY_MAX_AGE_MS;
  }

  private async invalidateAndClose(state: ActiveSubscription, reason: WorkGraphInvalidationReason): Promise<void> {
    if (!this.isCurrent(state)) return;
    // Remove the generation fence before awaiting network I/O. A delayed live
    // callback therefore cannot restore a node after this invalidation begins.
    this.activeByClient.delete(state.clientId);
    state.phase = 'closed';
    await this.sendInvalidation(state.clientId, state.generation, reason);
    await this.closeLive(state);
  }

  private async resetAndClose(state: ActiveSubscription, reason: 'gap' | 'replay-unavailable' | 'scope-changed'): Promise<void> {
    if (!this.isCurrent(state)) return;
    this.activeByClient.delete(state.clientId);
    state.phase = 'closed';
    await this.options.transport.send(state.clientId, {
      type: 'work-graph',
      action: 'stream',
      payload: { kind: 'reset-required', subscriptionGeneration: state.generation, reason },
    });
    await this.closeLive(state);
  }

  private async closeClientSubscription(clientId: string): Promise<void> {
    const state = this.activeByClient.get(clientId);
    if (state) await this.close(state);
  }

  private async close(state: ActiveSubscription): Promise<void> {
    if (this.activeByClient.get(state.clientId) === state) this.activeByClient.delete(state.clientId);
    state.phase = 'closed';
    await this.closeLive(state);
  }

  private async closeLive(state: ActiveSubscription): Promise<void> {
    const live = state.live;
    state.live = undefined;
    if (!live) return;
    try {
      await Promise.resolve(live.close());
    } catch (error) {
      this.options.logger?.warn('work graph live subscription close failed', {
        clientId: state.clientId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async failClosed(state: ActiveSubscription, error: unknown): Promise<void> {
    this.options.logger?.error('work graph subscription failed', {
      clientId: state.clientId,
      error: error instanceof Error ? error.message : String(error),
    });
    if (this.isCurrent(state)) await this.resetAndClose(state, 'replay-unavailable');
  }

  private async sendInvalidation(
    clientId: string,
    generation: string,
    reason: WorkGraphInvalidationReason,
  ): Promise<void> {
    await this.options.transport.send(clientId, {
      type: 'work-graph',
      action: 'stream',
      payload: { kind: 'invalidate', subscriptionGeneration: generation, reason },
    });
  }

  private async sendError(clientId: string, code: string, message: string): Promise<void> {
    await this.options.transport.send(clientId, {
      type: 'error',
      service: 'work-graph',
      code,
      message,
      timestamp: new Date(this.now()).toISOString(),
    });
  }
}

export const WORK_GRAPH_REPLAY_MAX_BATCHES = MAX_REPLAY_BATCHES;
