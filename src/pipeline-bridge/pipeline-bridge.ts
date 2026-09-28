// pipeline-bridge/pipeline-bridge.ts
import { DEPRECATED_DUAL_EMIT_ALIASES as EC_DEPRECATED_DUAL_EMIT_ALIASES } from '@connorhoehn/event-catalog';
import { trace, context, SpanStatusCode } from '@opentelemetry/api';
import { RecentEventIds } from './event-dedupe';
import { PIPELINE_LOCAL_DELIVERY } from '../pipeline-relay';
import { pipelineViewerChannel, PIPELINE_ALL_CHANNEL } from './pipeline-scope';
import { RunMetaStore, ownerOfEvent, approvalAudience, approvalsViewerChannel, approvalsRoleChannel, PIPELINE_APPROVALS_CHANNEL, type RunMeta } from './run-access';
import type { DeckReviseLastEventStore } from './deck-revise-replay';

// Uses require() so CommonJS module resolution path in tsconfig.server.json
// can find it without needing full NodeNext exports-map support.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PeriodicSweep } = require('distributed-core') as {
  PeriodicSweep: new (opts: {
    intervalMs: number;
    fn: () => void | Promise<void>;
    runOnStart?: boolean;
    onError?: (err: unknown) => void;
  }) => { start(): void; stop(): Promise<void> };
};

const BRIDGE_TRACER = trace.getTracer('realtime-examples');

/**
 * PipelineBridge — subscribes to a pipeline event source and forwards each
 * event over the gateway's WebSocket via PipelineService.emitEvent.
 *
 * Phase 1 (current): `eventSource` is a plain Node EventEmitter that emits
 *   `'event'` with payload `{ eventType, payload }` (or already-shaped
 *   `PipelineWireEvent` from the dev simulator).
 * Phase 3 (future): `eventSource` is a distributed-core `EventBus` instance.
 *   Provided it exposes either:
 *     - `.subscribeAll(handler)` returning an `unsubscribe()` function, or
 *     - the EventEmitter `.on('event', handler)` / `.off('event', handler)` shape,
 *   this bridge will work without modification.
 *
 * Channel fan-out (see PIPELINES_PLAN.md §14.1):
 *   - `pipeline:run:{runId}`  — when payload.runId is present
 *   - `pipeline:all`          — every event (observers only, NFR #138)
 *   - `pipeline:viewer:{userId}` — the events of runs that person started, sent
 *                                with `channel: 'pipeline:all'` on the wire; an
 *                                ordinary client's `pipeline:all` subscription
 *                                lands here (see pipeline-scope.ts)
 *   - `pipeline:approvals`    — events whose type starts with `pipeline.approval.`
 *
 * Frame shape delivered to subscribers is produced by PipelineService.emitEvent
 * (see PIPELINES_PLAN.md §14.3).
 */

// Token-rate ring buffer constants (see Part 1, Phase 4 wiring prep).
// 5000 entries ~= 2 minutes at 40 tok/s — enough for the 1s/10s/60s windows.
const TOKEN_RING_CAPACITY = Number(process.env.TOKEN_RING_CAPACITY) || 5000;
const TOKEN_EVENT_TYPE = 'pipeline.llm.token';

// Inter-token-arrival histogram bucket upper bounds (ms, exclusive on right
// except the last which is a catch-all). Chosen to cover the realistic range
// for LLM token deltas: the first few buckets zero in on healthy streaming
// (<50ms), the mid buckets surface first-token / stall signatures, and the
// 1000+ bucket catches anything pathological. Keep in sync with the
// BUCKET_LABELS array used for log output.
const INTER_TOKEN_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, Infinity];
const INTER_TOKEN_BUCKET_LABELS = [
  '0-10ms',
  '10-25ms',
  '25-50ms',
  '50-100ms',
  '100-250ms',
  '250-500ms',
  '500-1000ms',
  '1000+ms',
];

// Terminal run-event types that should flush the histogram for a runId.
const TERMINAL_RUN_EVENTS = new Set([
  'pipeline.run.completed',
  'pipeline.run.failed',
  'pipeline.run.cancelled',
]);

// ---------------------------------------------------------------------------
// Dual-emit alias suppression (hub task #2210)
// ---------------------------------------------------------------------------
//
// distributed-core's PipelineExecutor dual-publishes every lifecycle event
// under both the canonical colon-form (e.g. `pipeline:run:started`) and a
// deprecated dot-form alias (e.g. `pipeline.run.started`). The colon-form is
// canonicalised to dot-form by `mapBusEventToWireEvent`, so for every entry
// in this set the bridge receives TWO BusEvents that map to the same wire
// `eventType` with identical payload — only `version` (→ `seq`) differs.
//
// Without suppression the gateway emits two `pipeline:event` frames per
// logical event and EventStreamContext's `(runId, stepId, seq)` dedupe key
// admits both (their `seq`s differ by 1). Downstream this causes:
//   - `usePendingApprovals` increments n-of-m approval counts twice per click
//   - `usePipelineRuns` accumulates `tokensOut` twice on `llm.token`
//   - any non-idempotent listener double-fires
//
// Source of truth: `@connorhoehn/event-catalog` exports
// `DEPRECATED_DUAL_EMIT_ALIASES` (a ReadonlySet<string>) derived from the
// `aliases` arrays on each canonical colon-form P1/P2 pipeline declaration.
// The gateway extends that set with three gateway-local entries for the P0
// canonical dot-form names (`pipeline.run.checkpoint`,
// `pipeline.approval.requested`, `pipeline.approval.recorded`). EC's alias
// derivation only covers P1/P2 where dot-form is the deprecated alias side;
// P0 uses the reverse direction (dot-form canonical, colon-form alias), so
// the P0 dot-form names are absent from EC's set. DC removed dot-form
// dual-emit in v0.18.0; these entries are kept as a safety net for older
// event-sources or replay scenarios (suppression is harmless if the events
// never arrive, protective if they do).
const DEPRECATED_DUAL_EMIT_ALIASES: ReadonlySet<string> = new Set([
  ...EC_DEPRECATED_DUAL_EMIT_ALIASES,
  // Gateway-local extras — these three are the P0 canonical dot-form names
  // (pipeline.ts declares them as canonical; colon-form is the deprecated
  // alias direction). EC's `DEPRECATED_DUAL_EMIT_ALIASES` is built only from
  // the P1/P2 declarations where dot-form is the deprecated alias side, so
  // these P0 names are never included by that derivation.
  //
  // DC's PipelineExecutor removed dot-form dual-emit in v0.18.0, so these
  // entries are dead at runtime against DC ≥ v0.18.0. They are kept as a
  // safety net in case an older event-source or a replay scenario emits the
  // dot-form for these three events — suppression is harmless if the events
  // never arrive, and protective if they do.
  'pipeline.run.checkpoint',
  'pipeline.approval.requested',
  'pipeline.approval.recorded',
]);

/**
 * True when `busEvent` is the deprecated dot-form half of a known dual-emit
 * pair from distributed-core's PipelineExecutor. Identified by the RAW
 * `busEvent.type` string (no colon-form-to-dot canonicalisation) — colon-form
 * canonical events do NOT match this set even though they map to the same
 * wire `eventType` after `mapBusEventToWireEvent`.
 */
function isDeprecatedDualEmitAlias(busEvent: any): boolean {
  return !!(
    busEvent &&
    typeof busEvent.type === 'string' &&
    DEPRECATED_DUAL_EMIT_ALIASES.has(busEvent.type)
  );
}

// Interpretation thresholds for the per-run histogram summary. Tuned against
// the "steady stream ≈ 40 tok/s" assumption; tighten once real histogram data
// is available.
const STEADY_MEDIAN_MAX_MS = Number(process.env.STEADY_MEDIAN_MAX_MS) || 25;
const STEADY_P95_MAX_MS = Number(process.env.STEADY_P95_MAX_MS) || 100;
const BURSTY_MEDIAN_MIN_MS = Number(process.env.BURSTY_MEDIAN_MIN_MS) || 100;
const BURSTY_P95_MIN_MS = Number(process.env.BURSTY_P95_MIN_MS) || 500;

/**
 * True when `o` looks like a distributed-core `BusEvent<T>`:
 *   { id, type, payload, timestamp, sourceNodeId, version }
 * Distinguished from an already-shaped PipelineWireEvent (which uses
 * `eventType` + `emittedAt` and has no `version`).
 */
function isBusEvent(o: any): boolean {
  return !!(
    o &&
    typeof o === 'object' &&
    typeof o.type === 'string' &&
    o.version != null &&
    o.timestamp != null
  );
}

/**
 * Map a distributed-core `BusEvent<T>` to the gateway's `PipelineWireEvent`
 * envelope. Pure — no side effects.
 *
 *   BusEvent<T>:        { id, type, payload, timestamp, sourceNodeId, version }
 *   PipelineWireEvent:  { eventType, payload, seq, sourceNodeId, emittedAt }
 */
function mapBusEventToWireEvent(busEvent: any): any {
  return {
    eventType: typeof busEvent.type === 'string' ? busEvent.type.replace(/:/g, '.') : busEvent.type,
    payload: busEvent.payload,
    seq: busEvent.version,
    sourceNodeId: busEvent.sourceNodeId,
    emittedAt: busEvent.timestamp,
    // NFR #60: `seq` is the bus version counter, which restarts at 0 on a
    // fresh platform pod; the BusEvent id is unique across incarnations.
    ...(typeof busEvent.id === 'string' && busEvent.id ? { eventId: busEvent.id } : {}),
  };
}

/**
 * Nearest-rank percentile over an ascending-sorted numeric array. Returns 0
 * for an empty input. `q` is a fraction in [0, 1].
 */
function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  // sorted.length > 0 verified above; index lookups are in-bounds.
  if (q <= 0) return sorted[0]!;
  if (q >= 1) return sorted[sorted.length - 1]!;
  const rank = Math.ceil(q * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))]!;
}

interface PipelineBridgeOpts {
  eventSource: any;
  pipelineService: any;
  logger?: any;
  backpressureController?: any;
}

interface InterTokenEntry {
  lastTs: number;
  buckets: number[];
  gaps: number[];
  total: number;
  maxGap: number;
}

class PipelineBridge {
  eventSource: any;
  pipelineService: any;
  logger: any;

  _started: boolean;
  _unsubscribe: (() => void) | null;
  _boundHandler: (evt: any) => void;
  _lastEventAt: number | null;
  _recentEventIds: RecentEventIds;
  /**
   * NFR #138/#141: run id → who started it (and its document and approvers),
   * for the viewer and approval copies of each event. Local-only until the
   * server hands it the cache Redis (`setRunMetaStore`), after which a replica
   * that missed a run's start reads its owner back from there.
   */
  runMeta: RunMetaStore = new RunMetaStore();
  /** NFR #29: the latest revise event per deck, kept for a subscribe that lands mid-revise (null: not wired). */
  deckReviseLast: DeckReviseLastEventStore | null = null;
  /** Per-run ordered delivery while an owner lookup or a held subscribe is in flight. */
  _runChains: Map<string, Promise<void>> = new Map();
  duplicatesDropped: number;
  /**
   * NFR #58: where this replica delivers a frame. 'cluster' (default) sends
   * through the message router to every replica's subscribers — right when
   * this replica is the only one that hears the event (the MQ work queue).
   * 'local' delivers to this replica's own sockets only — right when every
   * replica hears every event (the Redis relay pattern-subscribes on all of
   * them), where 'cluster' gave each client one copy per replica.
   */
  deliveryScope: 'cluster' | 'local';

  _tokenRingCap: number;
  _tokenRing: number[];
  _tokenRingHead: number;
  _tokenRingSize: number;
  _tokenRateTimer: any;

  _interTokenByRun: Map<string, InterTokenEntry>;

  _backpressureController: any;
  _backpressureTotalDropped: number;
  _backpressureByStrategy: Record<string, number>;
  _backpressureDropHandler: ((evt: any) => void) | null;

  constructor({ eventSource, pipelineService, logger, backpressureController }: PipelineBridgeOpts = {} as any) {
    if (!eventSource) {
      throw new Error('PipelineBridge: eventSource is required');
    }
    if (!pipelineService || typeof pipelineService.emitEvent !== 'function') {
      throw new Error('PipelineBridge: pipelineService with .emitEvent is required');
    }

    this.eventSource = eventSource;
    this.pipelineService = pipelineService;
    this.logger = logger || console;

    this._started = false;
    this._unsubscribe = null;
    this._boundHandler = this._handleEvent.bind(this);

    this._lastEventAt = null;

    // NFR #35: MQ + Redis can both deliver one BusEvent; keep the first.
    this._recentEventIds = new RecentEventIds();
    this.duplicatesDropped = 0;
    this.deliveryScope = 'cluster';

    this._tokenRingCap = TOKEN_RING_CAPACITY;
    this._tokenRing = new Array(this._tokenRingCap);
    this._tokenRingHead = 0;
    this._tokenRingSize = 0;
    this._tokenRateTimer = null;

    this._interTokenByRun = new Map();

    this._backpressureController = backpressureController || null;
    this._backpressureTotalDropped = 0;
    this._backpressureByStrategy = Object.create(null);
    this._backpressureDropHandler = null;
    if (this._backpressureController && typeof this._backpressureController.on === 'function') {
      this._backpressureDropHandler = (evt: any) => this._handleBackpressureDrop(evt);
      this._backpressureController.on('bp.dropped.count', this._backpressureDropHandler);
    }
  }

  start(): void {
    if (this._started) {
      this.logger.warn?.('[pipeline-bridge] start() called but bridge already started');
      return;
    }

    if (typeof this.eventSource.subscribeAll === 'function') {
      const unsub = this.eventSource.subscribeAll((arg1: any, arg2: any) => {
        if (isBusEvent(arg1)) {
          if (this._isDuplicate(arg1)) return;
          if (isDeprecatedDualEmitAlias(arg1)) {
            this.logger.debug?.(
              `[pipeline-bridge] suppressing deprecated dual-emit alias type=${arg1.type}`,
            );
            return;
          }
          this._handleEvent(mapBusEventToWireEvent(arg1));
        } else {
          this._handleEvent({ eventType: arg1, payload: arg2 });
        }
      });
      this._unsubscribe = typeof unsub === 'function' ? unsub : null;
    } else if (typeof this.eventSource.on === 'function') {
      this.eventSource.on('event', this._boundHandler);
    } else {
      throw new Error(
        'PipelineBridge: eventSource must expose subscribeAll(handler) or on(event, handler)'
      );
    }

    this._tokenRateTimer = new PeriodicSweep({
      intervalMs: 1000,
      fn: () => this._reportTokenRate(),
      onError: (err) => this.logger.error('[pipeline-bridge] Token rate timer error', err),
    });
    this._tokenRateTimer.start();

    this._started = true;
    this.logger.info?.('[pipeline-bridge] started');
  }

  stop(): void {
    if (!this._started) return;

    try {
      if (this._unsubscribe) {
        this._unsubscribe();
      } else if (typeof this.eventSource.off === 'function') {
        this.eventSource.off('event', this._boundHandler);
      } else if (typeof this.eventSource.removeListener === 'function') {
        this.eventSource.removeListener('event', this._boundHandler);
      }
    } catch (err: any) {
      this.logger.warn?.('[pipeline-bridge] error during stop()', err?.message || err);
    }

    if (this._tokenRateTimer) {
      void this._tokenRateTimer.stop();
      this._tokenRateTimer = null;
    }

    if (this._backpressureController && this._backpressureDropHandler) {
      try {
        if (typeof this._backpressureController.off === 'function') {
          this._backpressureController.off('bp.dropped.count', this._backpressureDropHandler);
        } else if (typeof this._backpressureController.removeListener === 'function') {
          this._backpressureController.removeListener(
            'bp.dropped.count',
            this._backpressureDropHandler,
          );
        }
      } catch (err: any) {
        this.logger.debug?.(
          '[pipeline-bridge] error detaching backpressure listener',
          err?.message || err,
        );
      }
      this._backpressureDropHandler = null;
    }

    this._unsubscribe = null;
    this._started = false;
    this.logger.info?.('[pipeline-bridge] stopped');
  }

  /** A BusEvent whose `id` this gateway already fanned out (NFR #35). */
  _isDuplicate(busEvent: any): boolean {
    if (typeof busEvent?.id !== 'string' || busEvent.id === '') return false;
    if (!this._recentEventIds.seen(busEvent.id)) return false;
    this.duplicatesDropped += 1;
    this.logger.debug?.(`[pipeline-bridge] dropping second copy of event id=${busEvent.id} type=${busEvent.type}`);
    return true;
  }

  _handleEvent(evt: any): void {
    if (!evt || typeof evt !== 'object') {
      this.logger.warn?.('[pipeline-bridge] received malformed event (not an object)', evt);
      return;
    }

    // NFR #130: a Redis-relayed copy is heard on every replica, so it goes to
    // this replica's sockets only, even while MQ copies use cluster scope.
    const scope: 'cluster' | 'local' = evt[PIPELINE_LOCAL_DELIVERY] === true ? 'local' : this.deliveryScope;

    if (!evt.eventType && isBusEvent(evt)) {
      if (this._isDuplicate(evt)) return;
      if (isDeprecatedDualEmitAlias(evt)) {
        this.logger.debug?.(
          `[pipeline-bridge] suppressing deprecated dual-emit alias type=${evt.type}`,
        );
        return;
      }
      evt = mapBusEventToWireEvent(evt);
    }

    const { eventType, payload } = evt;
    if (!eventType || typeof eventType !== 'string') {
      this.logger.warn?.('[pipeline-bridge] received event with missing/invalid eventType', evt);
      return;
    }

    this._lastEventAt = Date.now();

    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const runId = safePayload.runId;

    if (eventType === TOKEN_EVENT_TYPE) {
      const now = Date.now();
      this._recordTokenEvent(now);
      if (runId) {
        this._recordInterTokenGap(runId, now);
      }
    }

    if (runId && TERMINAL_RUN_EVENTS.has(eventType)) {
      this._finalizeInterTokenHistogram(runId);
    }

    const envelope = { seq: evt.seq, sourceNodeId: evt.sourceNodeId, emittedAt: evt.emittedAt, ...(evt.eventId ? { eventId: evt.eventId } : {}) };

    const learned = runId ? this.runMeta.observe(eventType, safePayload) : null;
    if (runId) this.deckReviseLast?.observe(eventType, safePayload, envelope);
    const service = this.pipelineService as any;
    const releasesHeld = !!learned?.ownerId && typeof service?.hasHeldRunSubscriptions === 'function' && service.hasHeldRunSubscriptions(runId);
    const needsLookup = !!runId && this.runMeta.shared && !this.runMeta.getLocal(runId) && !ownerOfEvent(null, safePayload);
    if (runId && (this._runChains.has(runId) || releasesHeld || needsLookup)) {
      // NFR #141/#142: keep this run's frames in order behind a shared-owner
      // read or the release of subscribes that waited for the run to start.
      this._chainRun(runId, async () => {
        const meta = await this.runMeta.get(runId);
        if (releasesHeld) await service.releaseHeldRunSubscriptions(runId);
        this._fanOut(runId, eventType, safePayload, envelope, scope, meta);
      });
      return;
    }
    this._fanOut(runId, eventType, safePayload, envelope, scope, runId ? this.runMeta.getLocal(runId) ?? null : null);
  }

  _chainRun(runId: string, work: () => Promise<void>): void {
    const prev = this._runChains.get(runId) ?? Promise.resolve();
    const next = prev.then(work).catch((err: any) => {
      this.logger.warn?.('[pipeline-bridge] ordered run delivery failed', { runId, error: err?.message || String(err) });
    });
    this._runChains.set(runId, next);
    next.then(() => { if (this._runChains.get(runId) === next) this._runChains.delete(runId); });
  }

  _fanOut(runId: string | undefined, eventType: string, safePayload: any, envelope: any, scope: 'cluster' | 'local', meta: RunMeta | null): void {
    if (runId) {
      this._emit(`pipeline:run:${runId}`, eventType, safePayload, envelope, scope);
    }

    // Observers only (NFR #138); ordinary clients get the viewer copy below.
    this._emit(PIPELINE_ALL_CHANNEL, eventType, safePayload, envelope, scope);

    const owner = ownerOfEvent(meta, safePayload);
    if (owner) {
      this._emit(pipelineViewerChannel(owner), eventType, safePayload, envelope, scope, PIPELINE_ALL_CHANNEL);
    }

    if (eventType.startsWith('pipeline.approval.')) {
      // Observers only (NFR #140); the approvers and the run's owner get a
      // viewer copy, role approvers one on their role's channel.
      this._emit(PIPELINE_APPROVALS_CHANNEL, eventType, safePayload, envelope, scope);
      const audience = approvalAudience(meta, safePayload);
      for (const user of audience.users) {
        this._emit(approvalsViewerChannel(user), eventType, safePayload, envelope, scope, PIPELINE_APPROVALS_CHANNEL);
      }
      for (const role of audience.roles) {
        this._emit(approvalsRoleChannel(role), eventType, safePayload, envelope, scope, PIPELINE_APPROVALS_CHANNEL);
      }
    }
  }

  /** NFR #58: see `deliveryScope`. The server sets 'local' once the Redis relay is subscribed. */
  setDeliveryScope(scope: 'cluster' | 'local'): void {
    this.deliveryScope = scope;
    this.logger.info?.(`[pipeline-bridge] delivery scope: ${scope}`);
  }

  getLastEventAt(): number | null {
    return this._lastEventAt;
  }

  getTokenRate(): { perSec1s: number; perSec10s: number; perSec60s: number; windowSize: number } {
    const now = Date.now();
    const counts = this._countTokensInWindows(now, [1000, 10000, 60000]);
    // _countTokensInWindows returns an array of the same length as the windows
    // arg — here that's always 3 — so counts[0..2] are defined.
    return {
      perSec1s: counts[0]! / 1,
      perSec10s: counts[1]! / 10,
      perSec60s: counts[2]! / 60,
      windowSize: this._tokenRingSize,
    };
  }

  _recordTokenEvent(tsMs: number): void {
    this._tokenRing[this._tokenRingHead] = tsMs;
    this._tokenRingHead = (this._tokenRingHead + 1) % this._tokenRingCap;
    if (this._tokenRingSize < this._tokenRingCap) {
      this._tokenRingSize += 1;
    }
  }

  _countTokensInWindows(now: number, windowsMs: number[]): number[] {
    const counts = new Array(windowsMs.length).fill(0);
    const cutoffs = windowsMs.map((w) => now - w);
    for (let i = 0; i < this._tokenRingSize; i++) {
      const idx = (this._tokenRingHead - this._tokenRingSize + i + this._tokenRingCap) % this._tokenRingCap;
      // i < _tokenRingSize and ring entries through _tokenRingSize are populated
      // by _recordTokenEvent, so ts is defined. cutoffs[w] / counts[w] are
      // bounded by windowsMs.length so they're defined too.
      const ts = this._tokenRing[idx]!;
      for (let w = 0; w < windowsMs.length; w++) {
        if (ts >= cutoffs[w]!) counts[w] += 1;
      }
    }
    return counts;
  }

  _reportTokenRate(): void {
    const r = this.getTokenRate();
    if (r.perSec1s === 0 && r.perSec10s === 0 && r.perSec60s === 0) {
      return;
    }
    this.logger.info?.(
      `[pipeline-bridge] token-rate 1s=${r.perSec1s}ps 10s=${r.perSec10s}ps 60s=${r.perSec60s}ps (window=${r.windowSize}tok)`
    );
  }

  getInterTokenHistogram(runId: string): any | null {
    const entry = this._interTokenByRun.get(runId);
    if (!entry || entry.total === 0) return null;
    return this._summarizeInterTokenEntry(entry);
  }

  getBackpressureStats(): { totalDropped: number; byStrategy: Record<string, number> } {
    return {
      totalDropped: this._backpressureTotalDropped,
      byStrategy: { ...this._backpressureByStrategy },
    };
  }

  _recordInterTokenGap(runId: string, nowMs: number): void {
    let entry = this._interTokenByRun.get(runId);
    if (!entry) {
      entry = {
        lastTs: nowMs,
        buckets: new Array(INTER_TOKEN_BUCKETS_MS.length).fill(0),
        gaps: [],
        total: 0,
        maxGap: 0,
      };
      this._interTokenByRun.set(runId, entry);
      return;
    }

    const gap = nowMs - entry.lastTs;
    entry.lastTs = nowMs;
    if (gap < 0) return;

    for (let i = 0; i < INTER_TOKEN_BUCKETS_MS.length; i++) {
      // Bounded by loop condition; INTER_TOKEN_BUCKETS_MS[i] is defined.
      // entry.buckets was allocated with same length at lines 448/453.
      if (gap < INTER_TOKEN_BUCKETS_MS[i]!) {
        entry.buckets[i]! += 1;
        break;
      }
    }

    entry.total += 1;
    if (gap > entry.maxGap) entry.maxGap = gap;
    entry.gaps.push(gap);
  }

  _finalizeInterTokenHistogram(runId: string): void {
    const entry = this._interTokenByRun.get(runId);
    if (!entry) return;

    this._interTokenByRun.delete(runId);

    if (entry.total === 0) return;

    const summary = this._summarizeInterTokenEntry(entry);
    const header = `[pipeline-bridge] inter-token histogram for run ${runId}:`;
    const bucketLines = summary.buckets
      .filter((b: any) => b.count > 0)
      .map((b: any) => `  ${b.label.padEnd(11, ' ')}${String(b.count).padStart(4, ' ')} (${b.pct}%)`);
    const stats = `  median: ${summary.median}ms · p95: ${summary.p95}ms · max: ${summary.max}ms`;
    this.logger.info?.([header, ...bucketLines, stats].join('\n'));

    if (summary.median < STEADY_MEDIAN_MAX_MS && summary.p95 < STEADY_P95_MAX_MS) {
      this.logger.info?.(
        '[pipeline-bridge] stream is steady — drop-oldest is appropriate',
      );
    } else if (summary.median > BURSTY_MEDIAN_MIN_MS || summary.p95 > BURSTY_P95_MIN_MS) {
      this.logger.info?.(
        '[pipeline-bridge] stream is bursty — consider reject strategy',
      );
    }
  }

  _summarizeInterTokenEntry(entry: InterTokenEntry): any {
    const total = entry.total;
    const buckets = entry.buckets.map((count, i) => ({
      label: INTER_TOKEN_BUCKET_LABELS[i],
      count,
      pct: total > 0 ? Math.round((count / total) * 100) : 0,
    }));

    const sorted = entry.gaps.slice().sort((a, b) => a - b);
    const median = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);

    return {
      buckets,
      total,
      median,
      p95,
      max: entry.maxGap,
    };
  }

  _handleBackpressureDrop(evt: any): void {
    if (!evt || typeof evt !== 'object') return;
    const count = Number(evt.count) || 0;
    if (count <= 0) return;
    const strategy = typeof evt.strategy === 'string' ? evt.strategy : 'unknown';
    const key = evt.key != null ? String(evt.key) : 'unknown';

    this._backpressureTotalDropped += count;
    this._backpressureByStrategy[strategy] =
      (this._backpressureByStrategy[strategy] || 0) + count;

    this.logger.warn?.(
      `[pipeline-bridge] backpressure dropped count=${count} strategy=${strategy} key=${key}`,
    );
  }

  _emit(channel: string, eventType: string, payload: object, envelope?: any, scope: 'cluster' | 'local' = this.deliveryScope, wireChannel?: string): void {
    // Phase 51: wrap fan-out in a span so the active context (carried into
    // the WS frame via PipelineService.emitEvent → injectTraceparent) has a
    // meaningful traceparent value. When OTel is disabled this is a no-op
    // tracer and the span is essentially free.
    const runId = (payload && typeof payload === 'object' && (payload as any).runId) || undefined;
    const span = BRIDGE_TRACER.startSpan('pipeline.bridge.emit', {
      attributes: {
        'pipeline.channel': channel,
        'pipeline.event_type': eventType,
        ...(runId ? { 'pipeline.run_id': runId } : {}),
      },
    });
    const ctx = trace.setSpan(context.active(), span);
    try {
      context.with(ctx, () => {
        try {
          const opts = wireChannel ? { wireChannel } : undefined;
          const maybePromise = scope === 'local'
            ? this.pipelineService.emitEvent(channel, eventType, payload, envelope, { scope: 'local', ...opts })
            : opts
              ? this.pipelineService.emitEvent(channel, eventType, payload, envelope, opts)
              : this.pipelineService.emitEvent(channel, eventType, payload, envelope);
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch((err: any) => {
              this.logger.error?.(
                `[pipeline-bridge] emitEvent rejected for channel=${channel} eventType=${eventType}:`,
                err?.message || err,
              );
            });
          }
        } catch (err: any) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message ?? String(err) });
          this.logger.error?.(
            `[pipeline-bridge] emitEvent threw for channel=${channel} eventType=${eventType}:`,
            err?.message || err,
          );
        }
      });
    } finally {
      span.end();
    }
  }
}

export {
  PipelineBridge,
  mapBusEventToWireEvent,
  isBusEvent,
  isDeprecatedDualEmitAlias,
  DEPRECATED_DUAL_EMIT_ALIASES,
};
