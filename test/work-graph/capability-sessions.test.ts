import type { CollaborationCapability } from '@connorhoehn/realtime-modules/work-graph';

import {
  type CollaborationCapabilityDecision,
  WorkGraphCapabilitySessionGuard,
} from '../../src/work-graph/capabilitySessions';

const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] };
const target = { kind: 'node' as const, id: 'terminal-1' };
const nowMs = Date.parse('2026-09-19T16:00:00.000Z');

describe('WorkGraphCapabilitySessionGuard', () => {
  function harness(capability: CollaborationCapability = 'observe-terminal') {
    let decision: CollaborationCapabilityDecision = {
      decision: 'allow',
      requestState: 'accepted',
      target,
      capability,
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      policyRevision: 'policy-1',
    };
    const close = jest.fn();
    const open = jest.fn(() => ({ close }));
    const guard = new WorkGraphCapabilitySessionGuard(
      { authorize: async () => decision },
      () => nowMs,
      () => 'session-1',
    );
    return { guard, open, close, setDecision: (next: CollaborationCapabilityDecision) => { decision = next; } };
  }

  it('opens only the exact accepted capability and reauthorizes every use', async () => {
    const { guard, open } = harness('observe-terminal');
    const id = await guard.open({ viewer, requestId: 'request-1', target, capability: 'control-terminal', open });
    expect(id).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('closes an already-open observer on durable revocation and rejects further operations', async () => {
    const { guard, open, close, setDecision } = harness();
    const id = await guard.open({ viewer, requestId: 'request-1', target, capability: 'observe-terminal', open });
    expect(id).toBe('session-1');
    const operation = jest.fn(() => 'observed');
    expect(await guard.use(id!, operation)).toBe('observed');

    setDecision({
      decision: 'deny',
      requestState: 'revoked',
      target,
      capability: 'observe-terminal',
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      policyRevision: 'policy-2',
    });
    expect(await guard.use(id!, operation)).toBeNull();
    expect(close).toHaveBeenCalledWith('revoked');
    expect(await guard.use(id!, operation)).toBeNull();
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('actively closes matching source sessions on ACL invalidation', async () => {
    const { guard, open, close } = harness();
    await guard.open({ viewer, requestId: 'request-1', target, capability: 'observe-terminal', open });
    await guard.invalidateTarget(target, 'source-authorization-unavailable');
    expect(close).toHaveBeenCalledWith('source-authorization-unavailable');
    expect(guard.activeSessionCount).toBe(0);
  });
});
