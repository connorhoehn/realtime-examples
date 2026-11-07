// services/pipeline-service.ts
//
// The pure WS-channel subscription surface (subscribe / unsubscribe /
// disconnect / channel validation / local-fan-out + the basic BusEvent →
// `pipeline:event` frame shape) is delegated to `PipelineWsRouter` from
// `src/realtime-fanout/pipeline/PipelineWsRouter`. The gateway-side
// composite PipelineService below keeps everything that wraps that surface
// with gateway-only concerns:
//
//   - handleAction dispatcher (covers subscribe/unsubscribe via the router,
//     plus trigger / cancel / resolveApproval / resumeFromStep / getRun /
//     getHistory / resolveBreakpoint / test-emit / sim-emit gateway-side)
//   - handleTrigger / triggerFromWebhook / _invokeTrigger (Phase 48 webhook
//     forwarding lives here)
//   - handleCancel / handleResolveApproval / _doResolveApproval
//   - handleResumeFromStep / _doResumeFromStep / handleGetRun /
//     handleGetHistory / handleResolveBreakpoint
//   - handleTestEmit / handleSimEmit (dev shims, gated by
//     DCORE_ENABLE_TEST_EMIT=1)
//   - Phase 51 W3C traceparent injection on the emitted frame
//     (via injectTraceparent / withSpan)
//   - Phase 52 audit log wiring (AuditLog) + approval authz predicate
//     (ApprovalAuthzPredicate)
//   - PipelineModule reference + cancel/resolveApproval handler hooks
//   - In-memory mock store + lifecycle synthesis (dev shim when no
//     PipelineModule is wired)
//
// Test surfaces (clientChannels Map, _broadcastToLocalSubscribers,
// _isValidChannel, handleSubscribe/Unsubscribe/Disconnect, sendToClient/
// sendError, getStats) are exposed via thin delegate methods + a getter
// that returns the router's internal SubscriptionTracker (Map-compatible).
import { withSpan, injectTraceparent } from 'distributed-core';
import type { AuditLog, AuditAction } from './audit-log';
import type { ApprovalAuthzPredicate } from './approval-authz';
import { PIPELINE_ALL_CHANNEL, mayObservePipelineFirehose, pipelineViewerChannel } from '../pipeline-bridge/pipeline-scope';
import {
  PIPELINE_APPROVALS_CHANNEL,
  RUN_CHANNEL_PREFIX,
  approvalsRoleChannel,
  approvalsViewerChannel,
  type RunChannelAuthorizer,
} from '../pipeline-bridge/run-access';
import { DeckReviseLastEventStore, deckReviseDocumentOf } from '../pipeline-bridge/deck-revise-replay';
import { ErrorCodes } from '../utils/error-codes';

// Phase 50 — real Prometheus counters per pipeline operation (replaces the
// previous "synthetic / pre-registered but never incremented" state). Loaded
// via require so test-side stubs that bypass observability still work.
const _promMetrics: any = (() => {
  try {
    // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
    return require('../observability/metrics');
  } catch (_) {
    return null;
  }
})();
function _recordPipeline(kind: 'trigger' | 'approval' | 'cancel' | 'error'): void {
  if (!_promMetrics) return;
  try {
    if (kind === 'trigger' && typeof _promMetrics.recordPipelineTrigger === 'function') {
      _promMetrics.recordPipelineTrigger();
    } else if (kind === 'approval' && typeof _promMetrics.recordPipelineApproval === 'function') {
      _promMetrics.recordPipelineApproval();
    } else if (kind === 'cancel' && typeof _promMetrics.recordPipelineCancel === 'function') {
      _promMetrics.recordPipelineCancel();
    } else if (kind === 'error' && typeof _promMetrics.recordPipelineError === 'function') {
      _promMetrics.recordPipelineError();
    }
  } catch (_) {
    /* metrics emission must never break the operation */
  }
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PipelineWsRouter } = require('@connorhoehn/realtime-modules/pipeline') as {
  PipelineWsRouter: any;
};

/**
 * PipelineService — composes `PipelineWsRouter` (WS subscription surface)
 * with gateway-side trigger / cancel / approval / audit / authz / tracing /
 * PipelineModule wiring.
 *
 * See PIPELINES_PLAN.md §14 for the full WebSocket protocol.
 *
 * Client → server:
 *   { service: 'pipeline', action: 'subscribe'|'unsubscribe', channel }
 *   { service: 'pipeline', action: 'trigger'|'cancel'|'resolveApproval'|'resumeFromStep'|
 *                                  'getRun'|'getHistory', ...payload, correlationId? }
 *
 * Channels:
 *   pipeline:run:{runId}  — all events for one run
 *   pipeline:all          — every pipeline event (observers only); an ordinary
 *                           client is given its viewer slice (NFR #138)
 *   pipeline:approvals    — approval.requested / approval.recorded only
 */
class PipelineService {
  // Preserved for back-compat with any consumer reading these statics.
  static CHANNEL_PREFIXES: string[] = ['pipeline:run:', 'pipeline:all', 'pipeline:approvals'];
  static MAX_CHANNEL_LENGTH: number = 100;

  messageRouter: any;
  logger: any;
  metricsCollector: any;
  router: any; // PipelineWsRouter instance — composes the WS subscription surface
  eventSource: any;
  cancelHandler: any;
  resolveApprovalHandler: any;
  pipelineModule: any;
  /** NFR #142: subscribe-time check for `pipeline:run:<id>`; null keeps the old open behaviour (unit harnesses). */
  runAccess: RunChannelAuthorizer | null = null;
  /** NFR #142: run subscribes waiting for a run nobody knows yet to start: runId → clientId → request. */
  _heldRunSubs: Map<string, Map<string, { data: { channel: string }; exp: number }>> = new Map();
  /**
   * NFR #28: how many times each connection asked for a channel, by the
   * channel name it asked for. The router keeps one subscription per
   * (connection, channel) and one `unsubscribe` dropped it, so two hooks on
   * one socket following the same run lost frames when either unmounted.
   * A repeat subscribe is acked and counted; an unsubscribe only reaches the
   * router when the last reference goes.
   */
  _subRefs: Map<string, Map<string, number>> = new Map();
  /** NFR #29: the latest revise event per deck, served to a subscribe that lands mid-revise (null: no replay). */
  deckReviseLast: DeckReviseLastEventStore | null = null;
  // Phase 52 — append-only audit log for trigger / approval / cancel.
  auditLog: AuditLog | null;
  // Phase 52 — pluggable predicate that authorizes approval resolutions.
  approvalAuthz: ApprovalAuthzPredicate | null;
  _mockRuns?: Map<string, any>;
  _mockHistory?: Map<string, any[]>;

  constructor(messageRouter: any, logger: any, metricsCollector: any = null, options: any = {}) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
    // Compose the lifted WS-channel router. It owns clientChannels,
    // subscribe/unsubscribe/disconnect, _isValidChannel,
    // _broadcastToLocalSubscribers, sendToClient/sendError, and getStats.
    this.router = new PipelineWsRouter({
      messageRouter,
      logger,
      metricsCollector,
      // realtime-modules >= 0.107 refuses the cross-run firehoses unless
      // enabled. The gateway scopes both itself: `pipeline:all` is mapped to
      // the viewer's own channel for anyone but an observer (NFR #138) and
      // approval frames reach approvers and the owner only (NFR #140), and
      // checkChannelPermission runs pipelineChannelDenial on every subscribe.
      config: { maxChannelLength: PipelineService.MAX_CHANNEL_LENGTH, firehoses: { all: true, approvals: true } },
    });
    this.eventSource = options.eventSource || null;
    this.cancelHandler = options.cancelHandler || null;
    this.resolveApprovalHandler = options.resolveApprovalHandler || null;
    this.pipelineModule = options.pipelineModule || null;
    this.auditLog = options.auditLog || null;
    this.approvalAuthz = options.approvalAuthz || null;
  }

  /**
   * The in-memory subscription tracker (clientId → Set<channel>). Backed by
   * the composed PipelineWsRouter; exposed as a getter so test code that
   * pokes `svc.clientChannels.set(...)` continues to work after the swap.
   */
  get clientChannels(): Map<string, Set<string>> {
    return this.router.clientChannels;
  }

  /** Phase 52 — install the audit log post-construction (used by server bootstrap). */
  setAuditLog(log: AuditLog | null): void {
    this.auditLog = log;
  }

  /** Phase 52 — install the approval authz predicate (server bootstrap). */
  setApprovalAuthz(predicate: ApprovalAuthzPredicate | null): void {
    this.approvalAuthz = predicate;
  }

  /**
   * Resolve the authenticated userId for a clientId. Falls back to null
   * when the messageRouter doesn't expose `getClientData`, the client is
   * gone, or no userContext is attached (e.g. SKIP_AUTH dev mode where
   * the userContext is still synthesized).
   */
  /**
   * The verified person behind a socket — user id and organization from the
   * session token the auth middleware checked at connect — or null. This is
   * what a WebSocket trigger forwards to platform-api (NFR #72); the client's
   * own `triggeredBy` field is a claim and is never forwarded as identity.
   */
  _resolveActor(clientId: string): { userId: string; orgId: string | null } | null {
    if (!this.messageRouter || typeof this.messageRouter.getClientData !== 'function') return null;
    try {
      const ctx = this.messageRouter.getClientData(clientId)?.userContext;
      const userId = ctx?.userId;
      if (typeof userId !== 'string' || userId.length === 0) return null;
      const orgId = typeof ctx.orgId === 'string' && ctx.orgId.length > 0 ? ctx.orgId : null;
      return { userId, orgId };
    } catch {
      return null;
    }
  }

  _resolveUserId(clientId: string): string | null {
    if (!this.messageRouter || typeof this.messageRouter.getClientData !== 'function') {
      return null;
    }
    try {
      const data = this.messageRouter.getClientData(clientId);
      const userId = data && data.userContext && data.userContext.userId;
      return typeof userId === 'string' && userId.length > 0 ? userId : null;
    } catch {
      return null;
    }
  }

  /**
   * Append an audit entry. Failures are caught + logged so an audit-table
   * outage never blocks the underlying operation.
   */
  async _audit(
    action: AuditAction,
    resourceId: string,
    actorUserId: string | null,
    extra: { runId?: string; decision?: 'approve' | 'reject'; reason?: string; metadata?: Record<string, unknown> } = {},
  ): Promise<void> {
    if (!this.auditLog) return;
    try {
      await this.auditLog.append({
        actorUserId: actorUserId || 'anonymous',
        action,
        resourceId,
        timestamp: Date.now(),
        ...(extra.runId ? { runId: extra.runId } : {}),
        ...(extra.decision ? { decision: extra.decision } : {}),
        ...(extra.reason ? { reason: extra.reason } : {}),
        ...(extra.metadata ? { metadata: extra.metadata } : {}),
      });
    } catch (err: any) {
      this.logger?.warn?.('[pipeline] audit append failed (non-fatal)', {
        action,
        resourceId,
        error: err?.message || String(err),
      });
    }
  }

  /**
   * Wire a PipelineModule (from distributed-core, or the in-process mock shim
   * created by pipeline-bridge). Forwards trigger / getRun / getHistory /
   * resumeFromStep when set; otherwise the dev fallbacks below kick in.
   */
  setPipelineModule(mod: any): void {
    this.pipelineModule = mod;
  }

  /**
   * Wire a pipeline event source (typically the same EventEmitter that backs
   * PipelineBridge) so development-only actions like `test-emit` can inject
   * synthetic events. Called from server.js after both are created.
   */
  setEventSource(source: any): void {
    this.eventSource = source;
  }

  /**
   * Register the cancel handler. In Phase 4 this wraps
   * `PipelineModule.deleteResource(runId)`. Without a handler, cancel falls
   * back to emitting `pipeline.run.cancelled` on the local event source so
   * the frontend still receives a cancelled event end-to-end.
   */
  setCancelHandler(fn: any): void {
    this.cancelHandler = fn;
  }

  /**
   * Register the resolveApproval handler. In Phase 4 this wraps
   * `PipelineModule.resolveApproval(runId, stepId, userId, decision, comment?)`.
   * Without a handler, resolveApproval falls back to emitting
   * `pipeline.approval.recorded` on the local event source so the frontend
   * receives a recorded event end-to-end.
   *
   * Expected positional signature:
   *   fn(runId: string, stepId: string, userId: string, decision: 'approve'|'reject', comment?: string) => Promise<void>
   *
   * Note: the wire format uses `decidedBy` for the approver; the gateway maps
   * `decidedBy → userId` at this boundary before invoking the handler.
   */
  setResolveApprovalHandler(fn: any): void {
    this.resolveApprovalHandler = fn;
  }

  /**
   * Dispatch an incoming action to its handler. Unknown actions reply with an error frame.
   *
   * Subscribe/unsubscribe are delegated to the composed PipelineWsRouter;
   * everything else stays gateway-side so trigger / cancel / approval /
   * audit / authz / tracing layer above the router cleanly.
   */
  async handleAction(clientId: string, action: string, data: any): Promise<void> {
    try {
      switch (action) {
        case 'subscribe':
          return await this.handleSubscribe(clientId, data);
        case 'unsubscribe':
          return await this.handleUnsubscribe(clientId, data);
        case 'cancel':
          return await this.handleCancel(clientId, data);
        case 'resolveApproval':
          return await this.handleResolveApproval(clientId, data);
        case 'trigger':
          return await this.handleTrigger(clientId, data);
        case 'resumeFromStep':
          return await this.handleResumeFromStep(clientId, data);
        case 'getRun':
          return await this.handleGetRun(clientId, data);
        case 'getHistory':
          return await this.handleGetHistory(clientId, data);
        case 'resolveBreakpoint':
          return await this.handleResolveBreakpoint(clientId, data);
        case 'test-emit':
          return this.handleTestEmit(clientId, data);
        case 'sim-emit':
          return this.handleSimEmit(clientId, data);
        default:
          this.sendError(clientId, `Unknown pipeline action: ${action}`);
      }
    } catch (error) {
      this.logger.error(`Error handling pipeline action ${action} for client ${clientId}:`, error);
      this.sendError(clientId, 'Internal server error');
    }
  }

  /**
   * Subscribe a client to a pipeline channel. Thin pass-through to the
   * composed router so callers (and tests) that invoke handleSubscribe
   * directly continue to work.
   */
  async handleSubscribe(clientId: string, data: { channel: string }): Promise<void> {
    const channel = data?.channel;
    if (typeof channel === 'string' && channel) {
      const refs = this._subRefs.get(clientId);
      const count = refs?.get(channel) ?? 0;
      if (count > 0 && this._isSubscribed(clientId, channel)) {
        // NFR #28: a second consumer on this socket. Already subscribed;
        // count it and ack so the caller's own state machine settles.
        refs!.set(channel, count + 1);
        this.sendToClient(clientId, {
          type: 'pipeline',
          action: 'subscribed',
          channel,
          refs: count + 1,
          timestamp: new Date().toISOString(),
        });
        return;
      }
      await this._subscribeOnce(clientId, data);
      if (this._isSubscribed(clientId, channel)) {
        const map = refs ?? new Map<string, number>();
        map.set(channel, 1);
        this._subRefs.set(clientId, map);
      }
      return;
    }
    return this._subscribeOnce(clientId, data);
  }

  /** NFR #28: whether the router (or a scoped stand-in for `channel`) holds a subscription for this connection. */
  _isSubscribed(clientId: string, channel: string): boolean {
    const mine: Set<string> | undefined = this.router.clientChannels.get?.(clientId);
    if (!mine || mine.size === 0) return false;
    if (mine.has(channel)) return true;
    if (channel === PIPELINE_ALL_CHANNEL) {
      const userId = this._resolveUserId(clientId);
      return !!userId && mine.has(pipelineViewerChannel(userId));
    }
    if (channel === PIPELINE_APPROVALS_CHANNEL) {
      return this._approvalScopeChannels(clientId).some((c) => mine.has(c));
    }
    return false;
  }

  /** NFR #28: drop one reference; true when the channel should really be unsubscribed now. */
  _releaseRef(clientId: string, channel: string): boolean {
    const refs = this._subRefs.get(clientId);
    const count = refs?.get(channel) ?? 0;
    if (count > 1) {
      refs!.set(channel, count - 1);
      return false;
    }
    if (refs) {
      refs.delete(channel);
      if (refs.size === 0) this._subRefs.delete(clientId);
    }
    return true;
  }

  async _subscribeOnce(clientId: string, data: { channel: string }): Promise<void> {
    const channel = data?.channel;
    if (channel === PIPELINE_ALL_CHANNEL && !this._mayObserveAll(clientId)) {
      return this._subscribeViewerScope(clientId);
    }
    if (channel === PIPELINE_APPROVALS_CHANNEL && !this._mayObserveAll(clientId)) {
      return this._subscribeApprovalsScope(clientId);
    }
    if (typeof channel === 'string' && channel.startsWith(RUN_CHANNEL_PREFIX) && this.runAccess) {
      // Frames that go by while the decision is made (a Redis read, a
      // platform call) are kept and handed over on allow, so an authorized
      // subscriber misses nothing the check cost it.
      const already = !!this.router.clientChannels.get?.(clientId)?.has?.(channel);
      if (!already) this._openAuthBuffer(channel, clientId);
      let decision;
      let buffered: any[] = [];
      try {
        decision = await this.runAccess.authorize(this._userContext(clientId), channel, clientId);
      } finally {
        if (!already) buffered = this._closeAuthBuffer(channel, clientId);
      }
      if (decision.decision === 'deny') return this._refuseChannel(clientId, channel, decision.reason);
      if (decision.decision === 'pending') return this._holdRunSubscription(decision.runId, clientId, data);
      for (const frame of buffered) this.sendToClient(clientId, frame);
    }
    await this.router.handleSubscribe(clientId, data);
    await this._replayDeckReviseState(clientId, channel);
  }

  /**
   * NFR #29: a subscribe onto `pipeline:run:deck-revise:<documentId>` that
   * lands mid-revise (a reload, a second tab, another replica) gets the
   * latest revise event right after its `subscribed` ack, marked `replay`,
   * so the filmstrip shows the right phase at once — or clears, when the
   * last thing that happened was the end of the revise.
   */
  async _replayDeckReviseState(clientId: string, channel: unknown): Promise<void> {
    if (!this.deckReviseLast || typeof channel !== 'string' || !channel.startsWith(RUN_CHANNEL_PREFIX)) return;
    const documentId = deckReviseDocumentOf(channel.slice(RUN_CHANNEL_PREFIX.length));
    if (!documentId) return;
    if (!this.router.clientChannels.get?.(clientId)?.has?.(channel)) return;
    let last;
    try {
      last = await this.deckReviseLast.get(documentId);
    } catch {
      return;
    }
    if (!last) return;
    const frame: Record<string, any> = {
      type: 'pipeline:event',
      eventType: last.eventType,
      payload: last.payload,
      channel,
      seq: last.envelope?.seq,
      sourceNodeId: last.envelope?.sourceNodeId,
      emittedAt: last.envelope?.emittedAt,
      replay: true,
    };
    if (last.envelope?.eventId) frame.eventId = last.envelope.eventId;
    this.sendToClient(clientId, frame);
  }

  /** NFR #142: channel → clientId → frames seen while that client's subscribe is being decided. */
  _authBuffers: Map<string, Map<string, any[]>> = new Map();

  _openAuthBuffer(channel: string, clientId: string): void {
    const byClient = this._authBuffers.get(channel) ?? new Map<string, any[]>();
    byClient.set(clientId, []);
    this._authBuffers.set(channel, byClient);
  }

  _closeAuthBuffer(channel: string, clientId: string): any[] {
    const byClient = this._authBuffers.get(channel);
    const frames = byClient?.get(clientId) ?? [];
    byClient?.delete(clientId);
    if (byClient && byClient.size === 0) this._authBuffers.delete(channel);
    return frames;
  }

  /**
   * Loop 29c / NFR #176: a frame that names a run (getRun, getHistory,
   * cancel, resumeFromStep, resolveBreakpoint, resolveApproval) is checked
   * against the run first — the same RunChannelAuthorizer the run channel's
   * subscribe uses. Read for snapshots/history; owner for cancel/resume/
   * breakpoint; owner, named approver or document reader for an approval.
   * Not wired (tests, no platform) → allowed, as before.
   */
  async _mayActOnRun(clientId: string, runId: string, kind: 'read' | 'owner' | 'approve', action: string, correlationId: any): Promise<boolean> {
    if (!this.runAccess) return true;
    let ok = false;
    try {
      ok = await this.runAccess.mayActOnRun(this._userContext(clientId), String(runId), kind, clientId);
    } catch (err: any) {
      this.logger?.warn?.('[pipeline] run access check failed — refusing', { runId, action, error: err?.message || err });
      ok = false;
    }
    if (!ok) {
      this.logger?.warn?.('[pipeline] run action refused', { runId, action, kind, userId: this._resolveUserId(clientId) });
      this.sendError(clientId, `AUTH_FORBIDDEN: not allowed to ${action} this run`, correlationId);
    }
    return ok;
  }

  _userContext(clientId: string): any {
    try {
      return this.messageRouter?.getClientData?.(clientId)?.userContext ?? null;
    } catch {
      return null;
    }
  }

  /** NFR #142: the gateway's authz refusal frame (AUTHZ_CHANNEL_DENIED), naming the channel. */
  _refuseChannel(clientId: string, channel: string, reason: string): void {
    this.logger.warn?.('[pipeline] subscribe refused', { clientId, channel, reason });
    if (this.metricsCollector?.recordMetric) this.metricsCollector.recordMetric('AuthorizationDenials', 1);
    this.sendToClient(clientId, {
      type: 'error',
      service: 'pipeline',
      code: ErrorCodes.AUTHZ_CHANNEL_DENIED,
      message: reason,
      channel,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * NFR #142: a run no replica or the platform knows yet — the client
   * subscribed before the run's start reached us, or holds an id that never
   * runs. Nothing is delivered for it; the subscribe is decided when the
   * run's start names its owner (the bridge calls `releaseHeldRunSubscriptions`),
   * or dropped after ten minutes.
   */
  _holdRunSubscription(runId: string, clientId: string, data: { channel: string }): void {
    const now = Date.now();
    if (this._heldRunSubs.size > 5_000) {
      for (const [id, held] of this._heldRunSubs) {
        for (const [c, h] of held) if (h.exp <= now) held.delete(c);
        if (held.size === 0) this._heldRunSubs.delete(id);
      }
      if (this._heldRunSubs.size > 5_000) return this._refuseChannel(clientId, data.channel, 'too many pipeline subscriptions waiting');
    }
    const held = this._heldRunSubs.get(runId) ?? new Map();
    held.set(clientId, { data, exp: now + 10 * 60_000 });
    this._heldRunSubs.set(runId, held);
  }

  hasHeldRunSubscriptions(runId: string): boolean {
    return this._heldRunSubs.has(runId);
  }

  async releaseHeldRunSubscriptions(runId: string): Promise<void> {
    const held = this._heldRunSubs.get(runId);
    if (!held) return;
    this._heldRunSubs.delete(runId);
    const now = Date.now();
    for (const [clientId, { data, exp }] of held) {
      if (exp <= now) continue;
      try {
        await this.handleSubscribe(clientId, data);
      } catch (err: any) {
        this.logger.warn?.('[pipeline] held run subscribe failed', { clientId, runId, error: err?.message });
      }
    }
  }

  /** NFR #140: the approval channels an ordinary client gets for `pipeline:approvals`: its own, and its roles'. */
  _approvalScopeChannels(clientId: string): string[] {
    const ctx = this._userContext(clientId);
    const userId = typeof ctx?.userId === 'string' && ctx.userId ? ctx.userId : null;
    if (!userId) return [];
    const roles = Array.isArray(ctx?.roles) ? ctx.roles.filter((r: unknown) => typeof r === 'string' && r) : [];
    return [approvalsViewerChannel(userId), ...roles.map((r: string) => approvalsRoleChannel(r))];
  }

  async _subscribeApprovalsScope(clientId: string): Promise<void> {
    const channels = this._approvalScopeChannels(clientId);
    if (channels.length === 0) {
      this.sendError(clientId, 'pipeline:approvals needs a signed-in user');
      return;
    }
    for (const channel of channels) {
      const ok = await this.messageRouter.subscribeToChannel(clientId, channel);
      if (ok === false) continue;
      this.router.clientChannels.addSubscription(clientId, channel);
    }
    this.sendToClient(clientId, {
      type: 'pipeline',
      action: 'subscribed',
      channel: PIPELINE_APPROVALS_CHANNEL,
      scope: 'viewer',
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * NFR #138: may this socket have the unfiltered firehose? Observer role or a
   * verified admin (see pipeline-scope.ts). A router without client data —
   * unit tests, a bare harness — keeps the old open behaviour.
   */
  _mayObserveAll(clientId: string): boolean {
    if (!this.messageRouter || typeof this.messageRouter.getClientData !== 'function') return true;
    try {
      return mayObservePipelineFirehose(this.messageRouter.getClientData(clientId)?.userContext);
    } catch {
      return false;
    }
  }

  /**
   * An ordinary client's `pipeline:all`: its own viewer channel, which carries
   * the events of runs it started (the bridge sends them with
   * `channel: 'pipeline:all'`). The ack names `pipeline:all` so clients that
   * wait for it see what they asked for.
   */
  async _subscribeViewerScope(clientId: string): Promise<void> {
    const userId = this._resolveUserId(clientId);
    if (!userId) {
      this.sendError(clientId, 'pipeline:all needs a signed-in user');
      return;
    }
    const channel = pipelineViewerChannel(userId);
    const ok = await this.messageRouter.subscribeToChannel(clientId, channel);
    if (ok === false) return;
    this.router.clientChannels.addSubscription(clientId, channel);
    this.sendToClient(clientId, {
      type: 'pipeline',
      action: 'subscribed',
      channel: PIPELINE_ALL_CHANNEL,
      scope: 'viewer',
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Unsubscribe a client from a previously-subscribed pipeline channel.
   * Thin pass-through to the composed router.
   */
  async handleUnsubscribe(clientId: string, data: { channel: string }): Promise<void> {
    if (typeof data?.channel === 'string' && data.channel && !this._releaseRef(clientId, data.channel)) {
      // NFR #28: another consumer on this socket still follows the channel;
      // it stays subscribed, so no `unsubscribed` ack (that would be false).
      this.logger.debug?.(`[pipeline] ${clientId} released one reference to ${data.channel}; still subscribed`);
      return;
    }
    if (typeof data?.channel === 'string' && data.channel.startsWith(RUN_CHANNEL_PREFIX)) {
      const runId = data.channel.slice(RUN_CHANNEL_PREFIX.length);
      const held = this._heldRunSubs.get(runId);
      if (held?.delete(clientId) && held.size === 0) this._heldRunSubs.delete(runId);
    }
    if (data?.channel === PIPELINE_APPROVALS_CHANNEL) {
      const mine = this._approvalScopeChannels(clientId).filter((c) => this.router.clientChannels.get?.(clientId)?.has?.(c));
      if (mine.length > 0) {
        for (const channel of mine) {
          await this.messageRouter.unsubscribeFromChannel(clientId, channel);
          this.router.clientChannels.removeSubscription(clientId, channel);
        }
        this.sendToClient(clientId, {
          type: 'pipeline',
          action: 'unsubscribed',
          channel: PIPELINE_APPROVALS_CHANNEL,
          scope: 'viewer',
          timestamp: new Date().toISOString(),
        });
        return;
      }
    }
    if (data?.channel === PIPELINE_ALL_CHANNEL) {
      const userId = this._resolveUserId(clientId);
      const viewer = userId ? pipelineViewerChannel(userId) : null;
      if (viewer && this.router.clientChannels.get?.(clientId)?.has?.(viewer)) {
        await this.messageRouter.unsubscribeFromChannel(clientId, viewer);
        this.router.clientChannels.removeSubscription(clientId, viewer);
        this.sendToClient(clientId, {
          type: 'pipeline',
          action: 'unsubscribed',
          channel: PIPELINE_ALL_CHANNEL,
          scope: 'viewer',
          timestamp: new Date().toISOString(),
        });
        return;
      }
    }
    return this.router.handleUnsubscribe(clientId, data);
  }

  /**
   * Trigger a pipeline run. Delegates to the registered PipelineModule when one
   * exists; otherwise falls back to a synthetic in-memory run that fans
   * `pipeline.run.started` + `pipeline.run.completed` events through the local
   * event source so the frontend exercises the full WS path end-to-end.
   *
   * Wire shape: { service:'pipeline', action:'trigger', pipelineId, definition?,
   *               triggerPayload?, triggeredBy?, correlationId? }
   * Reply:      { type:'pipeline:ack', action:'trigger', runId, correlationId }
   */
  async handleTrigger(clientId: string, data: any): Promise<void> {
    const { pipelineId, definition, triggerPayload, triggeredBy, correlationId } = data || {};
    if (!pipelineId) {
      return this.sendError(clientId, 'trigger requires pipelineId', correlationId);
    }
    const actor = this._resolveActor(clientId);
    const actorUserId = actor?.userId ?? null;
    if (!actor) {
      this.logger.warn('[pipeline] WS trigger from a socket with no verified user; platform-api will apply its own auth', { clientId, pipelineId });
    }
    await withSpan(
      'pipeline.trigger',
      {
        'pipeline.id': pipelineId,
        'pipeline.action': 'trigger',
        'pipeline.transport': 'ws',
      },
      async (span) => {
        try {
          const { runId } = await this._invokeTrigger({
            pipelineId,
            definition,
            triggerPayload,
            triggeredBy,
            ...(actor ? { onBehalfOf: actor } : {}),
          });
          if (runId) span.setAttribute('pipeline.run_id', runId);
          _recordPipeline('trigger');
          // Phase 52 — audit successful trigger. Non-blocking; failures
          // logged inside `_audit`.
          void this._audit('pipeline.trigger', pipelineId, actorUserId, {
            runId,
            metadata: {
              triggeredBy: triggeredBy || null,
              source: 'ws',
            },
          });
          this.sendToClient(clientId, {
            type: 'pipeline:ack',
            action: 'trigger',
            runId,
            correlationId,
            timestamp: new Date().toISOString(),
          });
        } catch (err: any) {
          _recordPipeline('error');
          this.logger.error('[pipeline] trigger failed', { pipelineId, error: err?.message || err });
          this.sendError(clientId, `trigger failed: ${err?.message || err}`, correlationId);
        }
      },
    );
  }

  /**
   * Phase 48: trigger a pipeline run from an HTTP webhook (POST /hooks/pipeline/:path).
   *
   * Shares the same code path as WS-initiated triggers — webhooks become a
   * second producer of pipeline runs, identical in semantics. Returns the
   * downstream runId so the webhook responder can surface it back to the
   * caller for correlation.
   *
   * Throws on failure (missing pipelineId, PipelineModule rejection, etc.) so
   * the HTTP handler can map to a 4xx/5xx instead of silently swallowing.
   */
  async triggerFromWebhook(
    pipelineId: string,
    body: any,
    triggeredBy?: any,
  ): Promise<{ runId: string | undefined }> {
    if (!pipelineId) {
      throw new Error('triggerFromWebhook requires pipelineId');
    }
    return withSpan(
      'pipeline.trigger',
      {
        'pipeline.id': pipelineId,
        'pipeline.action': 'trigger',
        'pipeline.transport': 'webhook',
      },
      async (span) => {
        const resolvedTrigger = triggeredBy || { userId: 'webhook', triggerType: 'webhook' };
        let result: { runId: string | undefined };
        try {
          result = await this._invokeTrigger({
            pipelineId,
            definition: undefined,
            triggerPayload: body,
            triggeredBy: resolvedTrigger,
          });
        } catch (err) {
          _recordPipeline('error');
          throw err;
        }
        if (result.runId) span.setAttribute('pipeline.run_id', result.runId);
        _recordPipeline('trigger');
        // Phase 52 — audit webhook-initiated trigger. Actor is the
        // triggeredBy.userId when present, otherwise 'webhook' (matches
        // the unauthenticated webhook persona).
        const actor = (resolvedTrigger && typeof resolvedTrigger.userId === 'string')
          ? resolvedTrigger.userId
          : 'webhook';
        void this._audit('pipeline.trigger', pipelineId, actor, {
          runId: result.runId,
          metadata: {
            triggeredBy: resolvedTrigger,
            source: 'webhook',
          },
        });
        return result;
      },
    );
  }

  /**
   * Shared trigger plumbing used by both WS handleTrigger and HTTP
   * triggerFromWebhook. Delegates to PipelineModule.trigger when registered,
   * falls back to createResource, then to the in-memory mock as a last resort.
   */
  async _invokeTrigger({
    pipelineId,
    definition,
    triggerPayload,
    triggeredBy,
    onBehalfOf,
  }: {
    pipelineId: string;
    definition?: any;
    triggerPayload?: any;
    triggeredBy?: any;
    /** The verified socket identity (WS triggers only; NFR #72). */
    onBehalfOf?: { userId: string; orgId: string | null };
  }): Promise<{ runId: string | undefined }> {
    let runId: string | undefined;
    if (this.pipelineModule && typeof this.pipelineModule.trigger === 'function') {
      const result = await this.pipelineModule.trigger(
        pipelineId,
        definition,
        triggerPayload,
        triggeredBy,
        ...(onBehalfOf ? [{ onBehalfOf }] : []),
      );
      runId = result?.runId || result?.id;
    } else if (this.pipelineModule && typeof this.pipelineModule.createResource === 'function') {
      const resource = await this.pipelineModule.createResource({
        applicationData: {
          definition,
          triggerPayload,
          triggeredBy: triggeredBy || { userId: 'unknown', triggerType: 'manual' },
          pipelineId,
        },
      });
      const resourceData = (resource && resource.applicationData) || {};
      runId = resourceData.runId || resourceData.id || (resource && resource.id);
    } else {
      runId = this._mockTrigger({ pipelineId, definition, triggerPayload, triggeredBy });
    }
    return { runId };
  }

  /**
   * Resume a paused / failed run from a specific node. Delegates to the
   * PipelineModule when registered; without one, emits the
   * `pipeline:run:resumed-from-step` event onto the local source so subscribers
   * still observe the resume request.
   */
  async handleResumeFromStep(clientId: string, data: any): Promise<void> {
    const { runId, fromNodeId, correlationId } = data || {};
    if (!runId || !fromNodeId) {
      return this.sendError(clientId, 'resumeFromStep requires runId + fromNodeId', correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'owner', 'resume', correlationId))) return;
    return withSpan(
      'pipeline.resume',
      {
        'pipeline.run_id': runId,
        'pipeline.from_node_id': fromNodeId,
        'pipeline.action': 'resumeFromStep',
      },
      () => this._doResumeFromStep(clientId, runId, fromNodeId, correlationId),
    );
  }

  async _doResumeFromStep(clientId: string, runId: string, fromNodeId: string, correlationId: any): Promise<void> {
    try {
      if (this.pipelineModule && typeof this.pipelineModule.resumeFromStep === 'function') {
        await this.pipelineModule.resumeFromStep(runId, fromNodeId);
      } else if (this.eventSource && typeof this.eventSource.emit === 'function') {
        this.eventSource.emit('event', {
          // DC canonical form: matches PipelineExecutor 'pipeline:run:resumed-from-step'
          eventType: 'pipeline:run:resumed-from-step',
          payload: { runId, fromNodeId, at: new Date().toISOString() },
          seq: 0,
          sourceNodeId: 'gateway-local',
          emittedAt: Date.now(),
        });
      } else {
        return this.sendError(clientId, 'resumeFromStep not wired', correlationId);
      }
      this.sendToClient(clientId, {
        type: 'pipeline:ack',
        action: 'pipeline:run:resumed-from-step',
        runId,
        correlationId,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] resumeFromStep failed', { runId, error: err?.message || err });
      this.sendError(clientId, `resumeFromStep failed: ${err?.message || err}`, correlationId);
    }
  }

  /**
   * Reply with a `pipeline:snapshot` frame containing the current run state.
   * Falls back to the in-memory mock store when no PipelineModule is wired.
   */
  async handleGetRun(clientId: string, data: any): Promise<void> {
    const { runId, correlationId } = data || {};
    if (!runId) {
      return this.sendError(clientId, 'getRun requires runId', correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'read', 'read', correlationId))) return;
    try {
      let run = null;
      if (this.pipelineModule && typeof this.pipelineModule.getRun === 'function') {
        run = await this.pipelineModule.getRun(runId);
      } else {
        run = this._mockGetRun(runId);
      }
      this.sendToClient(clientId, {
        type: 'pipeline:snapshot',
        runId,
        run,
        correlationId,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] getRun failed', { runId, error: err?.message || err });
      this.sendError(clientId, `getRun failed: ${err?.message || err}`, correlationId);
    }
  }

  /**
   * Reply with a `pipeline:history` frame containing BusEvents from a given
   * version onward. Used by the frontend to replay state after a reconnect.
   */
  async handleGetHistory(clientId: string, data: any): Promise<void> {
    const { runId, fromVersion, correlationId } = data || {};
    if (!runId) {
      return this.sendError(clientId, 'getHistory requires runId', correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'read', 'read', correlationId))) return;
    const from = typeof fromVersion === 'number' ? fromVersion : 0;
    try {
      let events: any[] = [];
      if (this.pipelineModule && typeof this.pipelineModule.getHistory === 'function') {
        events = (await this.pipelineModule.getHistory(runId, from)) || [];
      } else {
        events = this._mockGetHistory(runId, from);
      }
      this.sendToClient(clientId, {
        type: 'pipeline:history',
        runId,
        fromVersion: from,
        events,
        correlationId,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] getHistory failed', { runId, error: err?.message || err });
      this.sendError(clientId, `getHistory failed: ${err?.message || err}`, correlationId);
    }
  }

  /**
   * Resolve a breakpoint (continue/step_over/resume_all). Forwards to
   * pipelineModule.resolveBreakpoint if available.
   */
  async handleResolveBreakpoint(clientId: string, data: any): Promise<void> {
    const { runId, stepId, action, correlationId } = data || {};
    if (!runId || !stepId) {
      return this.sendError(clientId, 'resolveBreakpoint requires runId + stepId', correlationId);
    }
    const validActions = ['continue', 'step_over', 'resume_all'];
    const resolvedAction = action || 'continue';
    if (!validActions.includes(resolvedAction)) {
      return this.sendError(clientId, `resolveBreakpoint action must be one of: ${validActions.join(', ')}`, correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'owner', 'resolve a breakpoint on', correlationId))) return;
    try {
      if (this.pipelineModule && typeof this.pipelineModule.resolveBreakpoint === 'function') {
        this.pipelineModule.resolveBreakpoint(runId, stepId, resolvedAction);
        this.logger.info('[pipeline] resolveBreakpoint dispatched', {
          runId, stepId, action: resolvedAction, correlationId,
        });
        // Send acknowledgement
        this.sendToClient(clientId, {
          type: 'pipeline:ack',
          action: 'resolveBreakpoint',
          runId,
          stepId,
          resolvedAction,
          correlationId,
          timestamp: new Date().toISOString(),
        });
      } else {
        return this.sendError(clientId, 'resolveBreakpoint not available (no pipelineModule)', correlationId);
      }
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] resolveBreakpoint failed', { runId, stepId, error: err?.message || err });
      this.sendError(clientId, `resolveBreakpoint failed: ${err?.message || err}`, correlationId);
    }
  }

  // ---------------------------------------------------------------------------
  // In-memory mock store — used when no PipelineModule is wired (Phase 4 dev).
  // Each mock run synthesizes started → step.started → step.completed →
  // run.completed events on a short timer so the frontend's full WS path is
  // exercisable without distributed-core embedded.
  // ---------------------------------------------------------------------------

  _ensureMockStore(): void {
    if (!this._mockRuns) this._mockRuns = new Map();
    if (!this._mockHistory) this._mockHistory = new Map();
  }

  _mockTrigger({ pipelineId, definition, triggerPayload, triggeredBy }: any): string {
    this._ensureMockStore();
    const runId = `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date().toISOString();
    const trigger = triggeredBy || { userId: 'unknown', triggerType: 'manual' };
    const run = {
      id: runId,
      pipelineId,
      pipelineVersion: definition?.version ?? 0,
      status: 'running',
      triggeredBy: trigger,
      ownerNodeId: 'gateway-mock',
      startedAt,
      currentStepIds: [],
      steps: {},
      context: triggerPayload || {},
    };
    this._mockRuns!.set(runId, run);
    this._mockHistory!.set(runId, []);
    this._emitMock(runId, 'pipeline.run.started', {
      runId, pipelineId, triggeredBy: trigger, at: startedAt,
    });

    // Synthesize a tiny lifecycle on a short timer so the frontend sees a
    // realistic event sequence end-to-end. Real execution comes from the
    // distributed-core PipelineModule once embedded.
    const triggerNode = (definition?.nodes || []).find((n: any) => n?.data?.type === 'trigger');
    const stepNode = (definition?.nodes || []).find((n: any) => n?.data?.type !== 'trigger') || triggerNode;
    const stepId = stepNode?.id || 'step-1';
    const nodeType = stepNode?.data?.type || 'transform';
    setTimeout(() => {
      const at = new Date().toISOString();
      const systemPrompt = (stepNode?.data as { systemPrompt?: unknown })?.systemPrompt;
      this._emitMock(runId, 'pipeline.step.started', {
        runId,
        stepId,
        nodeType,
        at,
        ...(typeof systemPrompt === 'string' && systemPrompt.length > 0
          ? { systemPrompt }
          : {}),
      });
    }, 25);
    setTimeout(() => {
      const at = new Date().toISOString();
      this._emitMock(runId, 'pipeline.step.completed', { runId, stepId, durationMs: 25, at });
    }, 60);
    setTimeout(() => {
      const at = new Date().toISOString();
      const stored = this._mockRuns!.get(runId);
      if (stored) {
        stored.status = 'completed';
        stored.completedAt = at;
        stored.durationMs = 100;
      }
      this._emitMock(runId, 'pipeline.run.completed', { runId, durationMs: 100, at });
    }, 100);

    return runId;
  }

  _emitMock(runId: string, eventType: string, payload: any): void {
    const history = this._mockHistory!.get(runId) || [];
    const seq = history.length;
    const envelope = {
      eventType,
      payload,
      seq,
      sourceNodeId: 'gateway-mock',
      emittedAt: Date.now(),
      version: seq, // BusEvent.version mirrors seq for the mock shim
    };
    history.push(envelope);
    this._mockHistory!.set(runId, history);
    if (this.eventSource && typeof this.eventSource.emit === 'function') {
      this.eventSource.emit('event', envelope);
    }
  }

  _mockGetRun(runId: string): any {
    this._ensureMockStore();
    return this._mockRuns!.get(runId) || null;
  }

  _mockGetHistory(runId: string, fromVersion: number): any[] {
    this._ensureMockStore();
    const history = this._mockHistory!.get(runId) || [];
    return history.filter((e: any) => e.seq >= fromVersion);
  }

  /**
   * Cancel a running pipeline. Phase 4 will wire `this.cancelHandler` to
   * `PipelineModule.deleteResource(runId)`. In Phase 1 (no handler set), this
   * falls back to synthesizing a `pipeline.run.cancelled` event on the local
   * event source so the frontend (via PipelineBridge → EventStreamContext)
   * receives the cancel end-to-end without the real distributed-core wiring.
   */
  async handleCancel(clientId: string, data: any): Promise<void> {
    const { runId, correlationId } = data || {};
    if (!runId) {
      return this.sendError(clientId, 'cancel requires runId', correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'owner', 'cancel', correlationId))) return;
    const actorUserId = this._resolveUserId(clientId);

    try {
      if (this.cancelHandler) {
        await this.cancelHandler(runId);
        this.logger.info('[pipeline] cancel dispatched to handler', { runId, correlationId });
      } else if (this.eventSource && typeof this.eventSource.emit === 'function') {
        // Phase 1 dev fallback: synthesize the cancelled event locally so the
        // bridge fans it out over pipeline:all and pipeline:run:{runId}.
        this.eventSource.emit('event', {
          eventType: 'pipeline.run.cancelled',
          payload: { runId, at: new Date().toISOString() },
          seq: 0,
          sourceNodeId: 'gateway-local',
          emittedAt: Date.now(),
        });
        this.logger.info('[pipeline] cancel emitted via local event source (no handler yet)', { runId, correlationId });
      } else {
        return this.sendError(clientId, 'cancel not wired — no handler or event source', correlationId);
      }

      _recordPipeline('cancel');
      // Phase 52 — audit successful cancel. Non-blocking.
      void this._audit('pipeline.cancel', runId, actorUserId, { runId });

      this.sendToClient(clientId, {
        type: 'pipeline:ack',
        action: 'cancel',
        runId,
        correlationId,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] cancel failed', { runId, error: err?.message || err });
      this.sendError(clientId, `cancel failed: ${err?.message || err}`, correlationId);
    }
  }

  /**
   * Resolve an approval request (approve/reject). Phase 4 will wire
   * `this.resolveApprovalHandler` to `PipelineModule.resolveApproval(...)`.
   * In Phase 1 (no handler set), this falls back to synthesizing a
   * `pipeline.approval.recorded` event on the local event source so the
   * frontend observes the decision being recorded end-to-end.
   */
  async handleResolveApproval(clientId: string, data: any): Promise<void> {
    const { runId, stepId, decision, comment, decidedBy, correlationId } = data || {};
    if (!runId || !stepId) {
      return this.sendError(clientId, 'resolveApproval requires runId + stepId', correlationId);
    }
    if (decision !== 'approve' && decision !== 'reject') {
      return this.sendError(clientId, 'resolveApproval decision must be "approve" or "reject"', correlationId);
    }
    return withSpan(
      'pipeline.approval.resolve',
      {
        'pipeline.run_id': runId,
        'pipeline.step_id': stepId,
        'pipeline.action': 'resolveApproval',
        'pipeline.approval.decision': decision,
      },
      () => this._doResolveApproval(clientId, runId, stepId, decision, comment, decidedBy, correlationId),
    );
  }

  async _doResolveApproval(
    clientId: string,
    runId: string,
    stepId: string,
    decision: string,
    comment: any,
    decidedBy: any,
    correlationId: any,
  ): Promise<void> {
    // Phase 52 — authorize first. Authoritative identity is the
    // authenticated userId on the WS connection; `decidedBy` from the wire
    // is informational and used only to populate the recorded event payload.
    // When no predicate is wired (e.g. tests), the action is allowed —
    // matches pre-Phase 52 behavior so the existing test surface keeps green.
    // NFR #176: the socket's identity only — a payload `decidedBy` never
    // stands in for it (it named anyone), and the run itself is checked.
    const actorUserId = this._resolveUserId(clientId);
    if (!actorUserId && this.runAccess) {
      return this.sendError(clientId, 'AUTH_FORBIDDEN: user is not authorized to resolve approvals', correlationId);
    }
    if (!(await this._mayActOnRun(clientId, runId, 'approve', 'resolve an approval on', correlationId))) return;
    const recordedBy = actorUserId ?? (typeof decidedBy === 'string' ? decidedBy : null);
    if (this.approvalAuthz) {
      let allowed = false;
      try {
        allowed = await this.approvalAuthz(actorUserId, null, runId, stepId);
      } catch (err: any) {
        this.logger?.error?.('[pipeline] approval authz threw — denying', {
          runId, stepId, error: err?.message || err,
        });
        allowed = false;
      }
      if (!allowed) {
        _recordPipeline('error');
        // Phase 52 — record the denial too (security signal). Non-blocking.
        void this._audit('pipeline.approval.resolve', runId, actorUserId, {
          runId,
          decision: decision as 'approve' | 'reject',
          reason: comment,
          metadata: { denied: true, reason: 'AUTH_FORBIDDEN' },
        });
        return this.sendError(
          clientId,
          'AUTH_FORBIDDEN: user is not authorized to resolve approvals',
          correlationId,
        );
      }
    }

    try {
      if (this.resolveApprovalHandler) {
        // Phase 4: Map decidedBy (wire field) → userId (module param).
        await this.resolveApprovalHandler(runId, stepId, recordedBy, decision, comment);
        this.logger.info('[pipeline] resolveApproval dispatched to handler', {
          runId, stepId, decision, correlationId,
        });
      } else if (this.eventSource && typeof this.eventSource.emit === 'function') {
        // Phase 1 fallback — emit the recorded event locally for the frontend.
        this.eventSource.emit('event', {
          eventType: 'pipeline.approval.recorded',
          payload: {
            runId,
            stepId,
            userId: recordedBy,
            decision,
            comment,
            at: new Date().toISOString(),
          },
          seq: 0,
          sourceNodeId: 'gateway-local',
          emittedAt: Date.now(),
        });
        this.logger.info('[pipeline] resolveApproval emitted via local event source (no handler yet)', {
          runId, stepId, decision, correlationId,
        });
      } else {
        return this.sendError(clientId, 'resolveApproval not wired', correlationId);
      }
      _recordPipeline('approval');
      // Phase 52 — audit successful approval. Non-blocking.
      void this._audit('pipeline.approval.resolve', runId, actorUserId, {
        runId,
        decision: decision as 'approve' | 'reject',
        reason: comment,
        metadata: { stepId, decidedByWire: decidedBy || null },
      });
      this.sendToClient(clientId, {
        type: 'pipeline:ack',
        action: 'resolveApproval',
        runId,
        stepId,
        correlationId,
        timestamp: Date.now(),
      });
    } catch (err: any) {
      _recordPipeline('error');
      this.logger.error('[pipeline] resolveApproval failed', { runId, stepId, error: err?.message || err });
      this.sendError(clientId, `resolveApproval failed: ${err?.message ?? err}`, correlationId);
    }
  }

  /**
   * Phase 4 integration point: called by the pipeline-bridge when the embedded
   * PipelineModule's EventBus emits a BusEvent. Broadcasts a `pipeline:event` frame
   * (shape: see PIPELINES_PLAN.md §14.3) to all subscribers of the given channel.
   *
   * The library's PipelineWsRouter.emitEvent does the same channel/eventType
   * guard + frame projection + broadcast, but does NOT inject the W3C
   * traceparent. Tracing (Phase 51) stays gateway-side, so this method
   * augments the lifted frame shape with traceparent/tracestate and then
   * delegates the broadcast to either the messageRouter (cross-node) or the
   * router's local fan-out helper (single-node / test).
   */
  async emitEvent(
    channel: string,
    eventType: string,
    payload: any,
    envelope: any,
    opts: { scope?: 'cluster' | 'local'; wireChannel?: string } = {},
  ): Promise<void> {
    if (!channel || !eventType) {
      this.logger.warn('[pipeline] emitEvent called with missing channel/eventType', { channel, eventType });
      return;
    }

    // Phase 51: attach W3C traceparent (when an active span context exists)
    // so the frontend can correlate this WS frame with the originating
    // gateway HTTP / WS span and any upstream pipeline-service spans.
    const tp = injectTraceparent();

    const frame: Record<string, any> = {
      type: 'pipeline:event',
      eventType,
      payload,
      // NFR #138: a viewer-channel copy says `pipeline:all`, what the client asked for.
      channel: opts.wireChannel ?? channel,
      seq: envelope?.seq,
      sourceNodeId: envelope?.sourceNodeId,
      emittedAt: envelope?.emittedAt,
    };
    // NFR #60: the BusEvent id — the dedupe key that survives a platform restart.
    if (typeof envelope?.eventId === 'string' && envelope.eventId) frame.eventId = envelope.eventId;
    if (tp?.traceparent) {
      frame.traceparent = tp.traceparent;
      if (tp.tracestate) frame.tracestate = tp.tracestate;
    }

    const waiting = this._authBuffers.get(channel);
    if (waiting) for (const frames of waiting.values()) if (frames.length < 500) frames.push(frame);

    // NFR #58: every replica hears a Redis-relayed event, so each delivers it
    // to its own sockets only; a cluster send from each would give every
    // client one copy per replica.
    if (opts.scope === 'local') {
      if (this.messageRouter && typeof this.messageRouter.broadcastToLocalChannel === 'function') {
        this.messageRouter.broadcastToLocalChannel(channel, frame);
      } else {
        this._broadcastToLocalSubscribers(channel, frame);
      }
      return;
    }

    if (this.messageRouter) {
      try {
        await this.messageRouter.sendToChannel(channel, frame);
      } catch (err: any) {
        this.logger.error(`[pipeline] Failed to broadcast event to ${channel}:`, err.message);
      }
    } else {
      this._broadcastToLocalSubscribers(channel, frame);
    }
  }

  /**
   * Local-only fallback broadcast (used when no messageRouter is available, e.g. tests).
   *
   * Iterates the composed router's subscription tracker but dispatches each
   * message through `this.sendToClient` so tests that override
   * `svc.sendToClient` to capture broadcasts continue to work after the swap.
   */
  _broadcastToLocalSubscribers(channel: string, message: any): void {
    for (const subscriberClientId of this.router.clientChannels.clientsSubscribedTo(channel)) {
      this.sendToClient(subscriberClientId, message);
    }
  }

  /**
   * Validates that a channel string matches one of the allowed pipeline channel formats.
   * Thin pass-through to the composed PipelineWsRouter.
   */
  _isValidChannel(channel: any): boolean {
    return this.router._isValidChannel(channel);
  }

  /**
   * Cleanup on client disconnect — unsubscribes from all tracked channels.
   * Thin pass-through to the composed PipelineWsRouter.
   */
  async handleDisconnect(clientId: string): Promise<void> {
    this._subRefs.delete(clientId);
    for (const [runId, held] of this._heldRunSubs) {
      if (held.delete(clientId) && held.size === 0) this._heldRunSubs.delete(runId);
    }
    return this.router.handleDisconnect(clientId);
  }

  sendToClient(clientId: string, message: any): void {
    this.router.sendToClient(clientId, message);
  }

  sendError(clientId: string, message: string, correlationId?: any): void {
    this.router.sendError(clientId, message, correlationId);
  }

  /**
   * Dev-only action: inject a synthetic event into the configured event source
   * so it fans out through PipelineBridge exactly like a real pipeline event.
   *
   * Gated by `DCORE_ENABLE_TEST_EMIT=1` (defensive — not enabled in production).
   * Payload shape (from client):
   *   { service: 'pipeline', action: 'test-emit',
   *     eventType: 'pipeline.webhook.triggered',
   *     payload: { ...arbitrary }, correlationId? }
   */
  handleTestEmit(clientId: string, data: any): void {
    if (process.env.DCORE_ENABLE_TEST_EMIT !== '1') {
      return this.sendError(clientId, 'test_emit_disabled', data?.correlationId);
    }
    const eventType = data?.eventType;
    if (!eventType || typeof eventType !== 'string') {
      return this.sendError(clientId, 'eventType is required', data?.correlationId);
    }
    if (!this.eventSource || typeof this.eventSource.emit !== 'function') {
      return this.sendError(clientId, 'event_source_unavailable', data?.correlationId);
    }
    try {
      this.eventSource.emit('event', { eventType, payload: data?.payload ?? {} });
    } catch (err: any) {
      this.logger.error('[pipeline] test-emit failed', err?.message || err);
      return this.sendError(clientId, 'test_emit_failed', data?.correlationId);
    }
    this.sendToClient(clientId, {
      type: 'pipeline',
      action: 'test-emit:ok',
      eventType,
      correlationId: data?.correlationId,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Dev-only simulator: fan a fully-shaped PipelineWireEvent (eventType,
   * payload, seq, sourceNodeId, emittedAt) through the configured event source
   * so the frontend can be exercised against "remote-like" events without the
   * real distributed-core PipelineModule wired up.
   *
   * Differs from `test-emit` in that it always stamps seq/sourceNodeId/
   * emittedAt — matching the production wire envelope — and replies with a
   * `pipeline:ack` frame rather than a legacy `pipeline`/`test-emit:ok` frame.
   *
   * Gated by `DCORE_ENABLE_TEST_EMIT=1` (same env flag — defensive; never on
   * in production).
   */
  async handleSimEmit(clientId: string, data: any): Promise<void> {
    if (process.env.DCORE_ENABLE_TEST_EMIT !== '1') {
      return this.sendError(clientId, 'sim-emit disabled (set DCORE_ENABLE_TEST_EMIT=1)', data?.correlationId);
    }
    const { eventType, payload } = data || {};
    if (!eventType) return this.sendError(clientId, 'sim-emit requires eventType', data?.correlationId);
    if (!this.eventSource) return this.sendError(clientId, 'sim-emit needs event source', data?.correlationId);
    this.eventSource.emit('event', {
      eventType,
      payload: payload ?? {},
      seq: (data?.seq ?? 0),
      sourceNodeId: 'sim',
      emittedAt: Date.now(),
    });
    this.sendToClient(clientId, {
      type: 'pipeline:ack',
      action: 'sim-emit',
      correlationId: data?.correlationId,
    });
  }

  getStats(): object {
    return this.router.getStats();
  }
}

export = PipelineService;
