import { randomUUID } from 'node:crypto';

import type {
  CollaborationCapability,
  PolicyDecision,
  WorkReferenceTarget,
  WorkReferenceTargetV2,
} from '@connorhoehn/realtime-modules/work-graph';

import type { AuthenticatedWorkGraphViewer } from './subscriptionService';

export type CapabilitySessionCloseReason =
  | 'expired'
  | 'revoked'
  | 'policy-changed'
  | 'source-authorization-unavailable'
  | 'feature-disabled'
  | 'closed';

export interface CollaborationCapabilityDecision {
  decision: PolicyDecision;
  requestState: 'requested' | 'accepted' | 'declined' | 'expired' | 'revoked';
  /** The persisted request's exact target and capability. */
  target: WorkReferenceTarget;
  capability: CollaborationCapability;
  expiresAt: string;
  policyRevision: string;
}

export interface CollaborationCapabilityAuthorizer {
  authorize(
    viewer: AuthenticatedWorkGraphViewer,
    requestId: string,
    target: WorkReferenceTarget,
    capability: CollaborationCapability,
  ): Promise<CollaborationCapabilityDecision>;
}

export interface CapabilitySessionHandle {
  /** Stop/detach the already-open source session; must be idempotent. */
  close(reason: CapabilitySessionCloseReason): void | Promise<void>;
}

export interface OpenCapabilitySessionRequest {
  viewer: AuthenticatedWorkGraphViewer;
  requestId: string;
  /** A v2 reference is accepted; its revision/anchor is not part of a grant. */
  target: WorkReferenceTarget | WorkReferenceTargetV2;
  capability: CollaborationCapability;
  /** Source adapters should abort pending attachment when this signal fires. */
  open(signal: AbortSignal): CapabilitySessionHandle | Promise<CapabilitySessionHandle>;
}

interface PendingCapabilitySession {
  request: OpenCapabilitySessionRequest;
  controller: AbortController;
  expiresAt?: number;
  reason?: CapabilitySessionCloseReason;
}

interface ActiveCapabilitySession {
  id: string;
  viewer: AuthenticatedWorkGraphViewer;
  requestId: string;
  target: WorkReferenceTarget;
  capability: CollaborationCapability;
  expiresAt: number;
  policyRevision: string;
  handle: CapabilitySessionHandle;
  closed: boolean;
}

/**
 * A capability is granted over a node or edge, not over a revision or an
 * anchor inside one. A v2 reference therefore narrows to its v1 target before
 * authorization: observing a terminal or viewing a run is the same permission
 * whichever slide the reader happened to click. Dropping the extras here is
 * also what keeps them out of the persisted session — the gateway reads v2
 * references, it never writes one.
 */
export function collaborationTarget(target: WorkReferenceTarget | WorkReferenceTargetV2): WorkReferenceTarget {
  return { kind: target.kind, id: target.id } as WorkReferenceTarget;
}

function sameTarget(left: WorkReferenceTarget, right: WorkReferenceTarget): boolean {
  return left.kind === right.kind && left.id === right.id;
}

function closeReason(decision: CollaborationCapabilityDecision, now: number): CapabilitySessionCloseReason {
  if (decision.decision === 'unavailable') return 'source-authorization-unavailable';
  if (decision.requestState === 'expired' || Date.parse(decision.expiresAt) <= now) return 'expired';
  if (decision.requestState === 'revoked' || decision.requestState === 'declined') return 'revoked';
  return 'policy-changed';
}

/**
 * Enforces accepted, capability-specific collaboration grants for already-open
 * observe/control sessions. Every privileged operation reauthorizes against
 * the durable request and source ACL; invalidation proactively closes handles.
 */
export class WorkGraphCapabilitySessionGuard {
  private readonly sessions = new Map<string, ActiveCapabilitySession>();
  private readonly pending = new Set<PendingCapabilitySession>();
  private enabled = true;

  constructor(
    private readonly authorizer: CollaborationCapabilityAuthorizer,
    private readonly now: () => number = Date.now,
    private readonly createId: () => string = randomUUID,
  ) {}

  async open(input: OpenCapabilitySessionRequest): Promise<string | null> {
    if (!this.enabled) return null;
    const request: OpenCapabilitySessionRequest = { ...input, target: collaborationTarget(input.target) };
    // Reserve before either await so invalidation also fences pending opens.
    const pending: PendingCapabilitySession = { request, controller: new AbortController() };
    this.pending.add(pending);
    let handle: CapabilitySessionHandle | undefined;
    let registered = false;
    try {
      const decision = await this.authorizer.authorize(
        request.viewer, request.requestId, request.target as WorkReferenceTarget, request.capability,
      );
      if (!this.canOpen(pending, decision)) return null;
      pending.expiresAt = Date.parse(decision.expiresAt);

      // Graph visibility does not activate a source. Only an exact accepted
      // capability may begin attachment, and revocation can cancel it.
      handle = await request.open(pending.controller.signal);
      if (pending.reason || !this.enabled || pending.expiresAt <= this.now()) return null;

      const latest = await this.authorizer.authorize(
        request.viewer, request.requestId, request.target as WorkReferenceTarget, request.capability,
      );
      if (!this.canOpen(pending, latest)
        || latest.policyRevision !== decision.policyRevision
        || pending.expiresAt <= this.now()) return null;

      const id = this.createId();
      this.sessions.set(id, {
        id, viewer: request.viewer, requestId: request.requestId,
        target: request.target as WorkReferenceTarget, capability: request.capability,
        expiresAt: Math.min(pending.expiresAt, Date.parse(latest.expiresAt)),
        policyRevision: latest.policyRevision, handle, closed: false,
      });
      registered = true;
      return id;
    } finally {
      this.pending.delete(pending);
      if (handle && !registered) await handle.close(pending.reason ?? 'policy-changed');
    }
  }

  /** Reauthorize immediately before each source observe/control operation. */
  async use<T>(sessionId: string, operation: () => T | Promise<T>): Promise<T | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.closed || !this.enabled) return null;
    if (session.expiresAt <= this.now()) {
      await this.close(session, 'expired');
      return null;
    }
    let decision: CollaborationCapabilityDecision;
    try {
      decision = await this.authorizer.authorize(
        session.viewer, session.requestId, session.target, session.capability,
      );
    } catch {
      await this.close(session, 'source-authorization-unavailable');
      return null;
    }
    // Revocation or the kill switch may have run while authorization awaited.
    if (session.closed || !this.enabled || this.sessions.get(sessionId) !== session) return null;
    const expiresAt = Date.parse(decision.expiresAt);
    if (decision.decision !== 'allow'
      || decision.requestState !== 'accepted'
      || decision.policyRevision !== session.policyRevision
      || decision.capability !== session.capability
      || !sameTarget(decision.target, session.target)
      || !Number.isFinite(expiresAt)
      || expiresAt <= this.now()
      || session.expiresAt <= this.now()) {
      await this.close(session, closeReason(decision, this.now()));
      return null;
    }
    session.expiresAt = Math.min(session.expiresAt, expiresAt);
    return operation();
  }

  /** Invoke after persisting request revocation or a source ACL revision. */
  async invalidateRequest(requestId: string, reason: CapabilitySessionCloseReason = 'revoked'): Promise<void> {
    this.cancelPending((pending) => pending.request.requestId === requestId, reason);
    const matches = [...this.sessions.values()].filter((session) => session.requestId === requestId);
    await Promise.all(matches.map((session) => this.close(session, reason)));
  }

  async invalidateTarget(
    input: WorkReferenceTarget | WorkReferenceTargetV2,
    reason: CapabilitySessionCloseReason,
  ): Promise<void> {
    const target = collaborationTarget(input);
    this.cancelPending((pending) => sameTarget(pending.request.target as WorkReferenceTarget, target), reason);
    const matches = [...this.sessions.values()].filter((session) => sameTarget(session.target, target));
    await Promise.all(matches.map((session) => this.close(session, reason)));
  }

  async sweepExpired(): Promise<void> {
    const now = this.now();
    this.cancelPending((pending) => pending.expiresAt !== undefined && pending.expiresAt <= now, 'expired');
    const expired = [...this.sessions.values()].filter((session) => session.expiresAt <= now);
    await Promise.all(expired.map((session) => this.close(session, 'expired')));
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    if (!enabled) {
      this.cancelPending(() => true, 'feature-disabled');
      await Promise.all([...this.sessions.values()].map((session) => this.close(session, 'feature-disabled')));
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) await this.close(session, 'closed');
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  private canOpen(pending: PendingCapabilitySession, decision: CollaborationCapabilityDecision): boolean {
    const expiresAt = Date.parse(decision.expiresAt);
    return !pending.reason && this.enabled
      && decision.decision === 'allow' && decision.requestState === 'accepted'
      && sameTarget(decision.target, pending.request.target as WorkReferenceTarget)
      && decision.capability === pending.request.capability
      && Number.isFinite(expiresAt) && expiresAt > this.now();
  }

  private cancelPending(matches: (pending: PendingCapabilitySession) => boolean, reason: CapabilitySessionCloseReason): void {
    for (const pending of this.pending) {
      if (!matches(pending) || pending.reason) continue;
      pending.reason = reason;
      pending.controller.abort();
    }
  }

  private async close(session: ActiveCapabilitySession, reason: CapabilitySessionCloseReason): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.id);
    await Promise.resolve(session.handle.close(reason));
  }
}
