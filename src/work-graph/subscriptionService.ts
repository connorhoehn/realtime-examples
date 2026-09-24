import type {
  ViewerWorkActivityDetail,
  ViewerWorkEffort,
  ViewerWorkOperation,
  WorkGraphDeltaOperation,
  WorkGraphQueryScope,
  WorkGraphQueryV2,
  WorkGraphSnapshotV2,
  WorkGraphStreamMessage,
} from '@connorhoehn/realtime-modules/work-graph';
import {
  WORK_GRAPH_LIMITS,
  WORK_GRAPH_V2_LIMITS,
  diffWorkGraphViewV2,
  validateWorkGraphQueryV2,
  type WorkGraphViewPatchV2,
} from '@connorhoehn/realtime-modules/work-graph';

import {
  WORK_GRAPH_REPLAY_MAX_AGE_MS,
  WorkGraphCursorCodec,
  WorkGraphCursorError,
} from './signedCursor';
import { resolveViewBase, VIEW_BASE_HASH, type WorkGraphViewBaseSource } from './viewBase';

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

/**
 * The additive v2 activity view. It travels beside the v1 delta operations
 * rather than replacing them: `operations` here are freshness leases, a
 * different thing from the graph mutations in `WorkGraphDeltaBatch.operations`.
 */
export interface WorkGraphViewV2 {
  query: WorkGraphQueryV2;
  temporal: WorkGraphSnapshotV2['temporal'];
  efforts: ViewerWorkEffort[];
  details: ViewerWorkActivityDetail[];
  /** Live source leases. An expired lease is removed, never re-rendered. */
  operations: ViewerWorkOperation[];
  eventBuckets: Array<{ at: string; count: number }>;
}

export interface StoredWorkGraphDeltaBatch {
  previousWatermark: number;
  watermark: number;
  policyRevision: string;
  operations: WorkGraphDeltaOperation[];
  committedAt: string;
  /**
   * Set by the platform when this batch moves the stream from an older
   * authorization revision to `policyRevision`, having proved the difference
   * is only entities created inside the replay (NFR #22). Without it, a
   * revision change is a permission change and closes the stream.
   */
  policyAdvancedFrom?: string;
  /** Only present when the platform answered a schemaVersion 2 replay. */
  view?: WorkGraphViewV2;
}

interface WorkGraphDeltaBatchV2Base {
  schemaVersion: 2;
  subscriptionGeneration: string;
  previousWatermark: number;
  watermark: number;
  cursor: string;
  policyRevision: string;
  operations: WorkGraphDeltaOperation[];
}

/**
 * v1 `WorkGraphDeltaBatch` plus the v2 view: whole, or — for a reader that
 * declared `viewPatch: 1` and already holds a view from this stream — as a
 * keyed patch against the view of the frame at `viewPatch.baseWatermark`
 * (NFR #66). v1 batches keep their shape.
 */
export type WorkGraphDeltaBatchV2 =
  | (WorkGraphDeltaBatchV2Base & { view: WorkGraphViewV2; viewPatch?: undefined })
  | (WorkGraphDeltaBatchV2Base & { view?: undefined; viewPatch: WorkGraphViewPatchV2 });

/**
 * Additive stream messages sent only to schemaVersion 2 subscriptions.
 * `operations-expired` withdraws freshness leases the revalidation loop has
 * outlived; a reader must stop animating those edges on receipt.
 */
export type WorkGraphStreamMessageV2 =
  | { kind: 'delta'; batch: WorkGraphDeltaBatchV2 }
  | { kind: 'operations-expired'; subscriptionGeneration: string; edgeIds: string[]; observedAt: string };

/** The platform cannot serve the requested schema version. */
export class WorkGraphSchemaUnsupportedError extends Error {
  constructor(readonly schemaVersion: number) {
    super(`work graph schema version ${schemaVersion} is unavailable from the platform`);
    this.name = 'WorkGraphSchemaUnsupportedError';
  }
}

export type WorkGraphLiveEvent =
  /**
   * `access`: the decision the platform produced this batch under (the live
   * feed's one-call replay, NFR #75). When present it is the pre-delivery
   * check; without it the batch is re-authorized before it is sent.
   */
  | { kind: 'delta'; batch: StoredWorkGraphDeltaBatch; access?: WorkGraphAccessDecision }
  | { kind: 'invalidate'; reason: WorkGraphInvalidationReason }
  /**
   * The feed saw a change it cannot express as deltas (a non-UTC day spans two
   * projection partitions, so the platform answers `complete: false`). The
   * viewer's access is unchanged; the browser only has to fetch a fresh
   * snapshot. Distinct from `invalidate`, which means access itself moved.
   */
  | { kind: 'reset'; reason: 'gap' | 'replay-unavailable' | 'source-unavailable' };

export interface WorkGraphLiveSubscription {
  /** Mutations through this watermark are supplied by replay. Later ones are live. */
  barrierWatermark: number;
  close(): void | Promise<void>;
  /**
   * Re-check now. Revalidation calls it when the platform's revision moved,
   * so the feed can either advance past new entities or invalidate.
   */
  refresh?(): void;
}

export interface WorkGraphReplayResult {
  batches: StoredWorkGraphDeltaBatch[];
  /** False means retention/compaction prevents a contiguous replay. */
  complete: boolean;
  /** Echoed when the request carried `fromPolicyRevision`: the revision now in force. */
  policyRevision?: string;
  /** `fromPolicyRevision` could not be advanced: access itself changed. */
  policyChanged?: true;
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
    /** Present only for schemaVersion 2 subscriptions. */
    view?: WorkGraphQueryV2,
  ): Promise<WorkGraphLiveSubscription>;
  replay(
    scope: WorkGraphQueryScope,
    request: {
      afterWatermark: number;
      throughWatermark: number;
      since: string;
      limit: number;
      view?: WorkGraphQueryV2;
      /** The revision the stream last accepted; lets the platform advance it past additions. */
      fromPolicyRevision?: string;
    },
  ): Promise<WorkGraphReplayResult>;
}

export interface WorkGraphSocketTransport {
  send(clientId: string, frame: WorkGraphOutboundFrame): void | Promise<void>;
}

export type WorkGraphOutboundFrame =
  | { type: 'work-graph'; action: 'stream'; payload: WorkGraphStreamMessage | WorkGraphStreamMessageV2 }
  | { type: 'error'; service: 'work-graph'; code: string; message: string; timestamp: string };

/** The time window and reconstruction mode a v2 subscription asks for. */
export interface WorkGraphSubscribeViewRequestV2 {
  windowStart: string;
  windowEnd: string;
  mode: 'live' | 'as-of';
}

export interface WorkGraphSubscribeFrame {
  personId: string;
  day: string;
  timezone: string;
  /** Absent only with `awaitAccess: 1`. */
  cursor?: string;
  subscriptionGeneration: string;
  /**
   * NFR #109: the reader's snapshot was refused and it is waiting for access.
   * No cursor, no stream: the gateway keeps a content-free placeholder for
   * this socket, re-authorizes it on the platform's access signal (and the
   * slow safety pass), and on allow answers `reset-required` /
   * `access-restored` so the reader fetches a fresh snapshot.
   */
  awaitAccess?: 1;
  /** Absent or 1 is the unchanged v1 frame. 2 additionally requires `view`. */
  schemaVersion?: 1 | 2;
  view?: WorkGraphSubscribeViewRequestV2;
  /** The reader applies `viewPatch` frames (realtime-modules >= 0.83). Ignored below v2. */
  viewPatch?: 1;
  /**
   * NFR #85: the `viewHash` of the snapshot the reader holds (it asked with
   * `viewBase=1`). When the gateway can prove that view from the shared store
   * the first frame is a patch against it; otherwise it is whole. Only with
   * `viewPatch: 1`.
   */
  baseViewHash?: string;
}

export interface WorkGraphSubscriptionServiceOptions {
  cursorCodec: WorkGraphCursorCodec;
  resolveViewer(clientId: string): AuthenticatedWorkGraphViewer | null | Promise<AuthenticatedWorkGraphViewer | null>;
  authorization: WorkGraphAuthorization;
  source: WorkGraphReplaySource;
  transport: WorkGraphSocketTransport;
  /** The shared store a snapshot publishes its view to (NFR #85). Absent: first frames are whole. */
  viewBases?: WorkGraphViewBaseSource;
  /**
   * NFR #21: access is re-checked when the platform signals a change
   * (`revalidateMatching`), when the stream's grant expires, and otherwise on
   * this slow safety pass (default 60 s, each stream at its own jittered time).
   */
  safetyIntervalMs?: number;
  safetyJitterMs?: number;
  random?: () => number;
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
  /** `scope.policyRevision` is the label the browser holds; it never changes mid-stream. */
  scope: WorkGraphQueryScope;
  /**
   * The platform's authorization revision this stream is currently entitled
   * to. It starts equal to the label and moves only through a batch the
   * platform marked `policyAdvancedFrom` this value (NFR #22).
   */
  acceptedPolicyRevision: string;
  watermark: number;
  phase: SubscriptionPhase;
  live?: WorkGraphLiveSubscription;
  buffered: WorkGraphLiveEvent[];
  chain: Promise<void>;
  /** Only set for schemaVersion 2; its absence is what keeps v1 identical. */
  viewQuery?: WorkGraphQueryV2;
  /** edgeId -> lease expiry, for the leases this client currently believes. */
  leases: Map<string, number>;
  /** The client declared it applies view patches. */
  viewPatch: boolean;
  /** When the safety pass next re-checks this stream (NFR #21). */
  nextCheckAt: number;
  /** An access signal named this stream; cleared when a check for it starts. */
  dueNow?: boolean;
  /** The platform's earliest grant expiry for this stream, as ms; the expiry re-check is scheduled from it. */
  accessExpiresAt?: number;
  /**
   * The last view this subscription sent, as sent, and the watermark of that
   * frame: the base of the next patch. Per socket, so it lives on the pod that
   * holds the socket; a reconnect to another replica opens a new subscription
   * whose first frame is whole.
   */
  sentView?: { watermark: number; view: WorkGraphViewV2 };
}

/**
 * NFR #109: a reader whose snapshot was refused, waiting on this socket for
 * access. Content-free by construction — the subscription intent and the
 * viewer, nothing the platform returned — so nothing here can leak: on allow
 * the reader is told to fetch a snapshot, which is where data is authorized.
 * It lives on the pod that holds the socket, like a stream, and goes with it.
 */
interface AwaitingAccess {
  clientId: string;
  generation: string;
  viewer: AuthenticatedWorkGraphViewer;
  query: Omit<WorkGraphQueryScope, 'organizationId' | 'viewerId' | 'policyRevision'>;
  /** What an access signal matches on; `policyRevision` is a label a wait does not hold. */
  scope: WorkGraphQueryScope;
  /** The slow safety pass re-asks at this time; a signal asks at once. */
  nextCheckAt: number;
  dueNow?: boolean;
  /** Dropped without a word past this: the reader keeps its "Try again". */
  expiresAt: number;
}

/** The fields the safety pass and a signal decide on; streams and waits both have them. */
type Revalidatable = Pick<ActiveSubscription, 'nextCheckAt' | 'dueNow'> & { accessExpiresAt?: number };

function validString(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function validSubscribeFrame(value: unknown): value is WorkGraphSubscribeFrame {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  const scoped = validString(frame.personId, MAX_IDENTIFIER_LENGTH)
    && validString(frame.day, 10)
    && /^\d{4}-\d{2}-\d{2}$/.test(frame.day)
    && validString(frame.timezone, MAX_TIMEZONE_LENGTH)
    && validString(frame.subscriptionGeneration, MAX_IDENTIFIER_LENGTH);
  if (!scoped) return false;
  if (frame.awaitAccess !== undefined) {
    // A wait names a scope and a generation, nothing else: no cursor to
    // continue from, no view to stream.
    return frame.awaitAccess === 1 && frame.cursor === undefined && frame.schemaVersion === undefined
      && frame.view === undefined && frame.viewPatch === undefined && frame.baseViewHash === undefined;
  }
  const base = validString(frame.cursor, 8 * 1_024);
  if (!base) return false;
  if (frame.schemaVersion === undefined || frame.schemaVersion === 1) return frame.view === undefined;
  if (frame.schemaVersion !== 2) return false;
  if (frame.baseViewHash !== undefined
    && (frame.viewPatch !== 1 || typeof frame.baseViewHash !== 'string' || !VIEW_BASE_HASH.test(frame.baseViewHash))) {
    return false;
  }
  // The v2 window is validated by the shared contract, which also bounds it to
  // the person's local day. A window the client widened is rejected here, not
  // silently clamped downstream.
  return subscribeViewQuery(frame as unknown as WorkGraphSubscribeFrame) !== null;
}

/** Composes and validates the shared v2 query from an accepted subscribe frame. */
function subscribeViewQuery(frame: WorkGraphSubscribeFrame): WorkGraphQueryV2 | null {
  const view = frame.view;
  if (view === null || typeof view !== 'object' || Array.isArray(view)) return null;
  const candidate = {
    schemaVersion: 2,
    personId: frame.personId,
    day: frame.day,
    timezone: frame.timezone,
    ...(view as unknown as Record<string, unknown>),
  };
  const validated = validateWorkGraphQueryV2(candidate);
  return validated.ok ? validated.value : null;
}

function isoInstant(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validLease(value: unknown): value is ViewerWorkOperation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const lease = value as Record<string, unknown>;
  const observedAt = isoInstant(lease.observedAt);
  const expiresAt = isoInstant(lease.expiresAt);
  return validString(lease.edgeId, MAX_IDENTIFIER_LENGTH)
    && validString(lease.processNodeId, MAX_IDENTIFIER_LENGTH)
    && validString(lease.attemptId, MAX_IDENTIFIER_LENGTH)
    && observedAt !== null && expiresAt !== null && observedAt < expiresAt;
}

/**
 * Structural check on the platform's v2 view before it reaches a browser. The
 * platform remains the authorization decision point; this only refuses a view
 * that is not the one this subscription asked for, or that exceeds the shared
 * limits.
 */
function validView(view: unknown, expected: WorkGraphQueryV2): view is WorkGraphViewV2 {
  if (view === null || typeof view !== 'object' || Array.isArray(view)) return false;
  const candidate = view as Record<string, unknown>;
  const query = candidate.query as WorkGraphQueryV2 | undefined;
  if (!query || !validateWorkGraphQueryV2(query).ok) return false;
  // The platform normalizes the window it answers for (a whole local day
  // asked as [00:00, next 00:00) comes back ending at 23:59:59.999), so the
  // answer must lie INSIDE the requested window rather than echo it. Exact
  // equality reset every whole-day browser stream on every change (NFR #69).
  if (query.personId !== expected.personId || query.day !== expected.day
    || query.timezone !== expected.timezone || query.mode !== expected.mode
    || Date.parse(query.windowStart) < Date.parse(expected.windowStart)
    || Date.parse(query.windowEnd) > Date.parse(expected.windowEnd)
    || Date.parse(query.windowStart) >= Date.parse(query.windowEnd)) return false;
  const temporal = candidate.temporal as Record<string, unknown> | undefined;
  const coverage = temporal?.coverage as Record<string, unknown> | undefined;
  if (!temporal || !coverage
    || !['live', 'as-of', 'recent'].includes(String(temporal.mode))
    || isoInstant(temporal.observedAt) === null
    || isoInstant(coverage.from) === null || isoInstant(coverage.through) === null
    || typeof coverage.complete !== 'boolean') return false;
  const { efforts, details, operations, eventBuckets } = candidate;
  return Array.isArray(efforts) && efforts.length <= WORK_GRAPH_V2_LIMITS.efforts
    && Array.isArray(details) && details.length <= WORK_GRAPH_LIMITS.snapshotNodes
    && Array.isArray(operations) && operations.length <= WORK_GRAPH_LIMITS.snapshotEdges
    && operations.every(validLease)
    && Array.isArray(eventBuckets) && eventBuckets.length <= WORK_GRAPH_V2_LIMITS.eventBuckets;
}

function isExpired(expiresAt: string | undefined, now: number): boolean {
  return expiresAt !== undefined && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now);
}

/**
 * For a decision the platform made. `unavailable` (it could not decide) never
 * gets here: that is an outage, answered with `reset(source-unavailable)`.
 */
const DEFAULT_SAFETY_INTERVAL_MS = 60_000;
const DEFAULT_SAFETY_JITTER_MS = 15_000;
/** NFR #109: how long a socket's wait for access is kept before it is dropped. */
const AWAIT_ACCESS_MAX_AGE_MS = 30 * 60_000;

/** The grant expiry the platform reported, as ms — the expiry re-check is scheduled from it (NFR #21). */
function accessExpiry(decision: WorkGraphAccessDecision): number | undefined {
  if (decision.expiresAt === undefined) return undefined;
  const at = Date.parse(decision.expiresAt);
  return Number.isFinite(at) ? at : undefined;
}

function denyReason(decision: WorkGraphAccessDecision, now: number): WorkGraphInvalidationReason {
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
  /** NFR #109: at most one wait per socket, replaced by any later intent from it. */
  private readonly awaitingByClient = new Map<string, AwaitingAccess>();
  private revalidating = false;
  private readonly now: () => number;
  private readonly safetyIntervalMs: number;
  private readonly safetyJitterMs: number;
  private readonly random: () => number;
  private enabled: boolean;

  constructor(private readonly options: WorkGraphSubscriptionServiceOptions) {
    this.now = options.now ?? Date.now;
    this.safetyIntervalMs = options.safetyIntervalMs ?? DEFAULT_SAFETY_INTERVAL_MS;
    this.safetyJitterMs = options.safetyJitterMs ?? DEFAULT_SAFETY_JITTER_MS;
    this.random = options.random ?? Math.random;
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
    // Any explicit intent from the socket replaces its wait: a stream that
    // opens is the wait's outcome, and one that is refused starts a new wait.
    this.awaitingByClient.delete(clientId);
    const query = { personId: frame.personId, day: frame.day, timezone: frame.timezone };
    if (frame.awaitAccess === 1) {
      await this.awaitAccess(clientId, frame.subscriptionGeneration, viewer, query);
      return;
    }
    let access: WorkGraphAccessDecision;
    try {
      access = await this.options.authorization.authorize(viewer, query);
    } catch {
      access = { decision: 'unavailable', grantState: 'missing', policyRevision: 'unavailable' };
    }
    const now = this.now();
    if (access.decision === 'unavailable') {
      // Right after a gateway boot the platform call can fail (not ready,
      // refused, 5xx). That is not a revocation: the reader keeps its graph
      // and retries with backoff instead of blanking the panel.
      await this.options.transport.send(clientId, {
        type: 'work-graph',
        action: 'stream',
        payload: { kind: 'reset-required', subscriptionGeneration: frame.subscriptionGeneration, reason: 'source-unavailable' },
      });
      return;
    }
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
      // Signature and expiry first; the revision is checked below, because a
      // cursor behind the current revision is a normal race (NFR #67).
      claims = this.options.cursorCodec.verify(frame.cursor ?? '');
      if (claims.organizationId !== scope.organizationId || claims.viewerId !== scope.viewerId
        || claims.personId !== scope.personId || claims.day !== scope.day || claims.timezone !== scope.timezone) {
        throw new WorkGraphCursorError('scope-mismatch');
      }
    } catch (error) {
      const reason = error instanceof WorkGraphCursorError && error.reason === 'expired'
        ? 'cursor-expired'
        : null;
      if (reason) await this.sendInvalidation(clientId, frame.subscriptionGeneration, reason);
      else await this.sendError(clientId, 'WORK_GRAPH_INVALID_CURSOR', 'Invalid work graph cursor.');
      return;
    }
    // NFR #67: a node created between the snapshot and this subscribe moves
    // the revision. The stream keeps the cursor's revision as its label and
    // asks the platform to advance it (`fromPolicyRevision` below): additions
    // only -> the replay carries them as deltas; anything else -> the platform
    // answers policyChanged and the stream is invalidated, as before.
    scope.policyRevision = claims.policyRevision;

    const viewQuery = frame.schemaVersion === 2 ? subscribeViewQuery(frame) : null;
    if (frame.schemaVersion === 2 && !viewQuery) {
      await this.sendError(clientId, 'WORK_GRAPH_INVALID_SUBSCRIPTION', 'Invalid work graph subscription.');
      return;
    }

    await this.closeClientSubscription(clientId);
    const state: ActiveSubscription = {
      clientId,
      generation: frame.subscriptionGeneration,
      viewer,
      query,
      scope,
      acceptedPolicyRevision: scope.policyRevision,
      watermark: claims.watermark,
      phase: 'opening',
      buffered: [],
      chain: Promise.resolve(),
      ...(viewQuery ? { viewQuery } : {}),
      leases: new Map(),
      viewPatch: viewQuery !== null && frame.viewPatch === 1,
      nextCheckAt: this.nextSafetyCheck(now),
      ...(accessExpiry(access) !== undefined ? { accessExpiresAt: accessExpiry(access) } : {}),
    };
    this.activeByClient.set(clientId, state);

    // NFR #85: the reader holds the snapshot's view; when the shared store
    // proves it (hash over this stream's scope + cursor watermark + the bytes)
    // it is the base of the first patch. Access was decided above; the base
    // itself never goes back to the reader, only what changed since.
    if (state.viewPatch && frame.baseViewHash) {
      const baseView = await resolveViewBase(this.options.viewBases, {
        organizationId: scope.organizationId,
        viewerId: scope.viewerId,
        personId: scope.personId,
        day: scope.day,
        timezone: scope.timezone,
        watermark: claims.watermark,
      }, frame.baseViewHash);
      if (!this.isCurrent(state)) return;
      if (baseView) state.sentView = { watermark: claims.watermark, view: baseView };
    }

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
      }, viewQuery ?? undefined);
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
        fromPolicyRevision: state.acceptedPolicyRevision,
        ...(viewQuery ? { view: viewQuery } : {}),
      });
      if (!this.isCurrent(state)) return;
      if (replay.policyChanged) {
        await this.invalidateAndClose(state, 'policy-changed');
        return;
      }
      if (!replay.complete || replay.batches.length > MAX_REPLAY_BATCHES) {
        await this.resetAndClose(state, 'replay-unavailable');
        return;
      }

      // An advancing replay runs to the platform's current watermark, which
      // can be past the barrier; buffered live events at or below it are then
      // skipped as already delivered.
      for (const batch of replay.batches) {
        if (!(await this.deliverBatch(state, batch))) return;
      }
      if (state.watermark < live.barrierWatermark) {
        await this.resetAndClose(state, 'gap');
        return;
      }

      while (state.buffered.length > 0 && this.isCurrent(state)) {
        const event = state.buffered.shift();
        if (event) await this.handleLiveEvent(state, event);
      }
      if (this.isCurrent(state)) state.phase = 'active';
    } catch (error) {
      if (error instanceof WorkGraphSchemaUnsupportedError) {
        await this.closeUnsupported(state, error);
        return;
      }
      await this.failClosed(state, error);
    }
  }

  /**
   * NFR #153: this socket holds an open, authorized stream of `personId`'s
   * activity — the exact rule a node on that graph is shown under, used to
   * decide the node's presence channel without another platform call.
   */
  grantsPerson(clientId: string, personId: string): boolean {
    const state = this.activeByClient.get(clientId);
    return !!state && state.phase !== 'closed' && state.query.personId === personId;
  }

  /**
   * NFR #172: the graph this socket has open (whose, which day, which
   * timezone), so a run subscribe can be decided on the same graph the
   * socket is shown — see `RunChannelAuthorizer.graphScopes`.
   */
  graphScopesFor(clientId: string): Array<{ personId: string; day: string; timezone: string }> {
    const state = this.activeByClient.get(clientId);
    if (!state || state.phase === 'closed') return [];
    return [{ personId: state.query.personId, day: state.query.day, timezone: state.query.timezone }];
  }

  async unsubscribe(clientId: string, generation: string): Promise<void> {
    if (this.awaitingByClient.get(clientId)?.generation === generation) this.awaitingByClient.delete(clientId);
    const state = this.activeByClient.get(clientId);
    if (!state || state.generation !== generation) return;
    await this.close(state);
  }

  async onClientDisconnect(clientId: string): Promise<void> {
    this.awaitingByClient.delete(clientId);
    await this.closeClientSubscription(clientId);
  }

  /** Kill switch: invalidate all visible graphs before closing their feeds. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.awaitingByClient.clear();
      await this.invalidateMatching({}, 'policy-changed');
    }
  }

  /**
   * NFR #109: the reader's snapshot was refused; it asks to be told when
   * access is back. Decided once now — access may already have returned
   * between the refusal and this frame — and then only when the platform's
   * signal names this viewer or person, or the slow safety pass comes round.
   * Nothing is streamed on a wait, and a wait outlives nothing: it goes with
   * the socket, with any later intent from it, or after 30 minutes.
   */
  private async awaitAccess(
    clientId: string,
    generation: string,
    viewer: AuthenticatedWorkGraphViewer,
    query: AwaitingAccess['query'],
  ): Promise<void> {
    await this.closeClientSubscription(clientId);
    const now = this.now();
    const waiting: AwaitingAccess = {
      clientId,
      generation,
      viewer,
      query,
      scope: { organizationId: viewer.organizationId, viewerId: viewer.viewerId, ...query, policyRevision: 'awaiting-access' },
      nextCheckAt: this.nextSafetyCheck(now),
      expiresAt: now + AWAIT_ACCESS_MAX_AGE_MS,
    };
    this.awaitingByClient.set(clientId, waiting);
    let access: WorkGraphAccessDecision | null = null;
    try {
      access = await this.options.authorization.authorize(viewer, query);
    } catch {
      // The platform could not answer: the wait stands and the safety pass asks again.
    }
    if (access) await this.settleWait(waiting, access);
  }

  /** On allow the wait is over and the reader is told once; anything else keeps it. */
  private async settleWait(waiting: AwaitingAccess, access: WorkGraphAccessDecision): Promise<void> {
    if (this.awaitingByClient.get(waiting.clientId) !== waiting) return;
    const now = this.now();
    if (access.decision === 'allow' && access.grantState === 'active' && !isExpired(access.expiresAt, now)) {
      this.awaitingByClient.delete(waiting.clientId);
      await this.options.transport.send(waiting.clientId, {
        type: 'work-graph',
        action: 'stream',
        payload: { kind: 'reset-required', subscriptionGeneration: waiting.generation, reason: 'access-restored' },
      });
      return;
    }
    if (!waiting.dueNow) waiting.nextCheckAt = this.nextSafetyCheck(now);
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
   * Re-checks every stream this replica holds (kill switch, pub/sub
   * reconnect — signals may have been missed — and tests). Each replica runs
   * over its own streams only; the platform stays the decision point.
   */
  async revalidateAll(): Promise<void> {
    await this.revalidate(() => true);
  }

  /**
   * The 1 s tick (NFR #21): only the streams whose safety time has come or
   * whose grant expiry has passed are asked about. An idle stream costs one
   * platform call per `safetyIntervalMs`, not one per second.
   */
  async revalidateDue(): Promise<void> {
    const now = this.now();
    await this.revalidate((state) => state.dueNow === true || state.nextCheckAt <= now
      || (state.accessExpiresAt !== undefined && state.accessExpiresAt <= now));
  }

  /**
   * The platform (or a membership writer) committed an access change: the
   * streams it can touch are re-checked at once. A signal names the person
   * whose grants changed and/or the viewer whose memberships changed; every
   * replica receives it and acts only on the streams it holds.
   */
  async revalidateMatching(
    scope: Partial<Pick<WorkGraphQueryScope, 'organizationId' | 'viewerId' | 'personId'>>,
  ): Promise<number> {
    // NFR #109: a socket waiting for access is matched by the same signal as
    // a stream — this replica's own waits, as with its streams.
    const matches: Revalidatable[] = [
      ...[...this.activeByClient.values()].filter((state) => sameScope(state.scope, scope)),
      ...[...this.awaitingByClient.values()].filter((waiting) => sameScope(waiting.scope, scope)),
    ];
    if (matches.length === 0) return 0;
    // Marked first: a pass already running (NFR #94: never doubled) would
    // otherwise swallow this signal; the mark survives that pass and the
    // next tick picks the stream up.
    for (const state of matches) state.dueNow = true;
    await this.revalidate((state) => state.dueNow === true);
    return matches.length;
  }

  private async revalidate(due: (state: Revalidatable) => boolean): Promise<void> {
    // NFR #94: a pass still running when the next one fires is not doubled —
    // under a slow platform the 1 s ticks used to stack, each adding one
    // authorize per stream.
    if (this.revalidating) return;
    this.revalidating = true;
    try {
      await this.revalidateOnce(due);
    } finally {
      this.revalidating = false;
    }
  }

  private nextSafetyCheck(now: number): number {
    return now + this.safetyIntervalMs + Math.floor(this.random() * this.safetyJitterMs);
  }

  private async revalidateOnce(due: (state: Revalidatable) => boolean): Promise<void> {
    // One decision per (viewer, query): `authorize` sees nothing else, so
    // streams that share both (several tabs, a team watching one person's
    // day) share the platform call instead of paying one each per second.
    const decisions = new Map<string, Promise<WorkGraphAccessDecision>>();
    const decide = (state: Pick<ActiveSubscription, 'viewer' | 'query'>): Promise<WorkGraphAccessDecision> => {
      const key = revalidationKey(state);
      let pending = decisions.get(key);
      if (!pending) {
        pending = this.options.authorization.authorize(state.viewer, state.query);
        decisions.set(key, pending);
      }
      return pending;
    };
    const now = this.now();
    const waits = [...this.awaitingByClient.values()].map(async (waiting) => {
      if (this.awaitingByClient.get(waiting.clientId) !== waiting) return;
      if (waiting.expiresAt <= now) {
        this.awaitingByClient.delete(waiting.clientId);
        return;
      }
      if (!due(waiting)) return;
      waiting.dueNow = false;
      let access: WorkGraphAccessDecision;
      try {
        access = await decide(waiting);
      } catch {
        if (!waiting.dueNow) waiting.nextCheckAt = this.nextSafetyCheck(this.now());
        return;
      }
      await this.settleWait(waiting, access);
    });
    await Promise.all([...waits, ...[...this.activeByClient.values()].map(async (state) => {
      if (!this.isCurrent(state) || !due(state)) return;
      state.dueNow = false;
      let access: WorkGraphAccessDecision;
      try {
        access = await decide(state);
      } catch {
        // An outage is not a revocation: the reader keeps its graph and refetches.
        await this.resetAndClose(state, 'source-unavailable');
        return;
      }
      if (!this.isCurrent(state)) return;
      const now = this.now();
      if (access.decision === 'unavailable') {
        await this.resetAndClose(state, 'source-unavailable');
      } else if (access.decision !== 'allow' || access.grantState !== 'active' || isExpired(access.expiresAt, now)) {
        await this.invalidateAndClose(state, denyReason(access, now));
      } else if (access.policyRevision !== state.acceptedPolicyRevision) {
        // The feed decides: new entities advance the stream as deltas, any
        // other difference invalidates it. Without a feed that can re-check,
        // a moved revision is treated as a permission change, as before.
        if (!state.dueNow) state.nextCheckAt = this.nextSafetyCheck(now);
        if (state.live?.refresh) state.live.refresh();
        else await this.invalidateAndClose(state, 'policy-changed');
      } else {
        // A signal that arrived during this check keeps the stream due.
        if (!state.dueNow) state.nextCheckAt = this.nextSafetyCheck(now);
        const expiresAt = accessExpiry(access);
        if (expiresAt !== undefined) state.accessExpiresAt = expiresAt;
        else delete state.accessExpiresAt;
        await this.expireLeases(state, now);
      }
    })]);
  }

  /**
   * A freshness lease is a source observation with an end, not a process
   * lifecycle. When one runs out the edge is withdrawn from `operations`; the
   * node's own status is untouched, because nothing about the work changed.
   */
  private async expireLeases(state: ActiveSubscription, now: number): Promise<void> {
    if (!state.viewQuery || state.leases.size === 0) return;
    const edgeIds: string[] = [];
    for (const [edgeId, expiresAt] of state.leases) {
      if (expiresAt <= now) {
        edgeIds.push(edgeId);
        state.leases.delete(edgeId);
      }
    }
    if (edgeIds.length === 0 || !this.isCurrent(state)) return;
    await this.options.transport.send(state.clientId, {
      type: 'work-graph',
      action: 'stream',
      payload: {
        kind: 'operations-expired',
        subscriptionGeneration: state.generation,
        edgeIds,
        observedAt: new Date(now).toISOString(),
      },
    });
  }

  /** The platform cannot serve this schema version: say so, do not downgrade. */
  private async closeUnsupported(state: ActiveSubscription, error: WorkGraphSchemaUnsupportedError): Promise<void> {
    if (this.activeByClient.get(state.clientId) === state) this.activeByClient.delete(state.clientId);
    state.phase = 'closed';
    await this.sendError(
      state.clientId,
      'WORK_GRAPH_SCHEMA_UNSUPPORTED',
      `Work graph schema version ${error.schemaVersion} is unavailable.`,
    );
    await this.closeLive(state);
  }

  getStats(): { activeSubscriptions: number; awaitingAccess: number; enabled: boolean } {
    return { activeSubscriptions: this.activeByClient.size, awaitingAccess: this.awaitingByClient.size, enabled: this.enabled };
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
    if (event.kind === 'reset') {
      await this.resetAndClose(state, event.reason);
      return;
    }
    await this.deliverBatch(state, event.batch, event.access);
  }

  private async deliverBatch(
    state: ActiveSubscription,
    batch: StoredWorkGraphDeltaBatch,
    producedUnder?: WorkGraphAccessDecision,
  ): Promise<boolean> {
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
    // The live feed's batch arrives with the decision the platform made in
    // the same call that produced it — as fresh as a second call, one round
    // trip fewer (NFR #75).
    let access: WorkGraphAccessDecision;
    try {
      access = producedUnder ?? await this.options.authorization.authorize(state.viewer, state.query);
    } catch {
      await this.resetAndClose(state, 'source-unavailable');
      return false;
    }
    const now = this.now();
    if (!this.isCurrent(state)) return false;
    if (access.decision === 'unavailable') {
      await this.resetAndClose(state, 'source-unavailable');
      return false;
    }
    if (access.decision !== 'allow' || access.grantState !== 'active' || isExpired(access.expiresAt, now)) {
      await this.invalidateAndClose(state, denyReason(access, now));
      return false;
    }
    // A batch under a newer revision is only acceptable when the platform
    // proved the move from the one this stream holds (created entities only).
    let accepted = state.acceptedPolicyRevision;
    if (batch.policyRevision !== accepted) {
      if (batch.policyAdvancedFrom !== accepted) {
        await this.invalidateAndClose(state, 'policy-changed');
        return false;
      }
      accepted = batch.policyRevision;
    }
    if (access.policyRevision !== accepted) {
      await this.invalidateAndClose(state, 'policy-changed');
      return false;
    }

    const cursor = this.options.cursorCodec.issue({
      scope: state.scope,
      watermark: batch.watermark,
      subscriptionGeneration: state.generation,
    });
    const common = {
      subscriptionGeneration: state.generation,
      previousWatermark: batch.previousWatermark,
      watermark: batch.watermark,
      cursor,
      policyRevision: state.scope.policyRevision,
      operations: batch.operations,
    };
    let message: WorkGraphStreamMessage | WorkGraphStreamMessageV2;
    let pendingView: WorkGraphViewV2 | undefined;
    if (state.viewQuery) {
      if (!validView(batch.view, state.viewQuery)) {
        await this.resetAndClose(state, 'replay-unavailable');
        return false;
      }
      // A lease that has already run out is dropped here rather than sent and
      // withdrawn a tick later: the reader must never animate a stale lease.
      const live = batch.view.operations.filter((lease) => Date.parse(lease.expiresAt) > now);
      state.leases = new Map(live.map((lease) => [lease.edgeId, Date.parse(lease.expiresAt)]));
      const view: WorkGraphViewV2 = { ...batch.view, operations: live };
      // NFR #66: patch against the view last sent on this stream when the
      // reader applies patches and the patch is the smaller frame.
      const base = state.viewPatch && state.sentView?.watermark === state.watermark ? state.sentView : undefined;
      const patch = base ? diffWorkGraphViewV2(base.view, view, base.watermark) : undefined;
      message = {
        kind: 'delta',
        batch: patch && JSON.stringify(patch).length < JSON.stringify(view).length
          ? { schemaVersion: 2, ...common, viewPatch: patch }
          : { schemaVersion: 2, ...common, view },
      };
      pendingView = view;
    } else {
      message = { kind: 'delta', batch: { schemaVersion: 1, ...common } };
    }
    if (!this.isCurrent(state)) return false;
    await this.options.transport.send(state.clientId, { type: 'work-graph', action: 'stream', payload: message });
    if (!this.isCurrent(state)) return false;
    state.watermark = batch.watermark;
    state.acceptedPolicyRevision = accepted;
    if (pendingView) state.sentView = { watermark: batch.watermark, view: pendingView };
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

  private async resetAndClose(
    state: ActiveSubscription,
    reason: 'gap' | 'replay-unavailable' | 'scope-changed' | 'source-unavailable',
  ): Promise<void> {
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
    // A platform call that timed out or was refused says nothing about the
    // replay: it is the transient case, so the browser keeps its graph and
    // refetches with backoff instead of at once (NFR #95 — under load these
    // were every "whole" first frame, and each immediate refetch added load).
    if (this.isCurrent(state)) await this.resetAndClose(state, isTransientSourceError(error) ? 'source-unavailable' : 'replay-unavailable');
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

/** Everything `authorize` is asked with; streams with the same key get the same answer. */
function revalidationKey(state: Pick<ActiveSubscription, 'viewer' | 'query'>): string {
  const { viewer, query } = state;
  return JSON.stringify([viewer.organizationId, viewer.viewerId, [...viewer.conversationIds].sort(),
    Object.entries(query).sort(([a], [b]) => a.localeCompare(b))]);
}

function isTransientSourceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  const code = (error as { code?: unknown; cause?: { code?: unknown } }).cause?.code ?? (error as { code?: unknown }).code;
  return typeof code === 'string' && ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)
    || /aborted due to timeout|fetch failed/i.test(error.message);
}
