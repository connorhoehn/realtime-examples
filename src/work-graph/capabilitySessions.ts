import { randomUUID } from 'node:crypto';

import type {
  CollaborationCapability,
  PolicyDecision,
  WorkReferenceTarget,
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
  target: WorkReferenceTarget;
  capability: CollaborationCapability;
  open(): CapabilitySessionHandle | Promise<CapabilitySessionHandle>;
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
  private enabled = true;

  constructor(
    private readonly authorizer: CollaborationCapabilityAuthorizer,
    private readonly now: () => number = Date.now,
    private readonly createId: () => string = randomUUID,
  ) {}

  async open(request: OpenCapabilitySessionRequest): Promise<string | null> {
    if (!this.enabled) return null;
    const decision = await this.authorizer.authorize(
      request.viewer,
      request.requestId,
      request.target,
      request.capability,
    );
    const expiresAt = Date.parse(decision.expiresAt);
    if (decision.decision !== 'allow'
      || decision.requestState !== 'accepted'
      || !sameTarget(decision.target, request.target)
      || decision.capability !== request.capability
      || !Number.isFinite(expiresAt)
      || expiresAt <= this.now()) {
      return null;
    }

    // Authorization happens before source activation, so graph viewing alone
    // never opens a shell or inherits the owner's writable terminal session.
    const handle = await request.open();
    const id = this.createId();
    this.sessions.set(id, {
      id,
      viewer: request.viewer,
      requestId: request.requestId,
      target: request.target,
      capability: request.capability,
      expiresAt,
      policyRevision: decision.policyRevision,
      handle,
      closed: false,
    });
    return id;
  }

  /** Reauthorize immediately before each source observe/control operation. */
  async use<T>(sessionId: string, operation: () => T | Promise<T>): Promise<T | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.closed || !this.enabled) return null;
    if (session.expiresAt <= this.now()) {
      await this.close(session, 'expired');
      return null;
    }
    const decision = await this.authorizer.authorize(
      session.viewer,
      session.requestId,
      session.target,
      session.capability,
    );
    if (decision.decision !== 'allow'
      || decision.requestState !== 'accepted'
      || decision.policyRevision !== session.policyRevision
      || decision.capability !== session.capability
      || !sameTarget(decision.target, session.target)
      || Date.parse(decision.expiresAt) <= this.now()) {
      await this.close(session, closeReason(decision, this.now()));
      return null;
    }
    return operation();
  }

  /** Invoke after persisting request revocation or a source ACL revision. */
  async invalidateRequest(requestId: string, reason: CapabilitySessionCloseReason = 'revoked'): Promise<void> {
    const matches = [...this.sessions.values()].filter((session) => session.requestId === requestId);
    await Promise.all(matches.map((session) => this.close(session, reason)));
  }

  async invalidateTarget(target: WorkReferenceTarget, reason: CapabilitySessionCloseReason): Promise<void> {
    const matches = [...this.sessions.values()].filter((session) => sameTarget(session.target, target));
    await Promise.all(matches.map((session) => this.close(session, reason)));
  }

  async sweepExpired(): Promise<void> {
    const now = this.now();
    const expired = [...this.sessions.values()].filter((session) => session.expiresAt <= now);
    await Promise.all(expired.map((session) => this.close(session, 'expired')));
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    if (!enabled) {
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

  private async close(session: ActiveCapabilitySession, reason: CapabilitySessionCloseReason): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.id);
    await Promise.resolve(session.handle.close(reason));
  }
}
