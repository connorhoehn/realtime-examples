import type { CollaborationCapability } from '@connorhoehn/realtime-modules/work-graph';

import {
  type CollaborationCapabilityDecision,
  WorkGraphCapabilitySessionGuard,
} from '../../src/work-graph/capabilitySessions';

const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] };
const target = { kind: 'node' as const, id: 'terminal-1' };
const nowMs = Date.parse('2026-09-19T16:00:00.000Z');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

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
    const authorize = jest.fn(async () => decision);
    const guard = new WorkGraphCapabilitySessionGuard(
      { authorize },
      () => nowMs,
      () => 'session-1',
    );
    return { guard, open, close, authorize, getDecision: () => decision, setDecision: (next: CollaborationCapabilityDecision) => { decision = next; } };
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

  it('rejects delayed authorization after a request is revoked during open', async () => {
    const { guard, open, authorize, getDecision } = harness();
    const authorization = deferred<CollaborationCapabilityDecision>();
    authorize.mockImplementationOnce(() => authorization.promise);
    const opening = guard.open({ viewer, requestId: 'request-1', target, capability: 'observe-terminal', open });
    await guard.invalidateRequest('request-1');
    authorization.resolve(getDecision());
    expect(await opening).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(guard.activeSessionCount).toBe(0);
  });

  it('aborts and closes a source that finishes attachment after revocation', async () => {
    const { guard, close } = harness();
    let signal: AbortSignal | undefined;
    const id = await guard.open({
      viewer, requestId: 'request-1', target, capability: 'observe-terminal',
      open: async (pendingSignal) => {
        signal = pendingSignal;
        await guard.invalidateRequest('request-1');
        return { close };
      },
    });
    expect(id).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith('revoked');
    expect(guard.activeSessionCount).toBe(0);
  });

  it('does not resurrect an in-flight attachment if the kill switch is re-enabled', async () => {
    const { guard, close } = harness();
    const id = await guard.open({
      viewer, requestId: 'request-1', target, capability: 'observe-terminal',
      open: async () => {
        await guard.setEnabled(false);
        await guard.setEnabled(true);
        return { close };
      },
    });
    expect(id).toBeNull();
    expect(close).toHaveBeenCalledWith('feature-disabled');
    expect(guard.activeSessionCount).toBe(0);
  });

  it('reauthorizes after source attachment and closes on an intervening denial', async () => {
    const { guard, close, getDecision, setDecision } = harness();
    const id = await guard.open({
      viewer, requestId: 'request-1', target, capability: 'observe-terminal',
      open: () => {
        setDecision({ ...getDecision(), decision: 'deny', requestState: 'revoked' });
        return { close };
      },
    });
    expect(id).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expect(guard.activeSessionCount).toBe(0);
  });

  it.each(['request', 'target', 'kill-switch'] as const)('rejects delayed operation approval after %s invalidation', async (invalidation) => {
    const { guard, open, authorize, getDecision, close } = harness('control-terminal');
    const id = await guard.open({ viewer, requestId: 'request-1', target, capability: 'control-terminal', open });
    const authorization = deferred<CollaborationCapabilityDecision>();
    authorize.mockImplementationOnce(() => authorization.promise);
    const operation = jest.fn(() => 'wrote input');
    const using = guard.use(id!, operation);
    if (invalidation === 'request') await guard.invalidateRequest('request-1');
    if (invalidation === 'target') await guard.invalidateTarget(target, 'policy-changed');
    if (invalidation === 'kill-switch') await guard.setEnabled(false);
    authorization.resolve(getDecision());
    expect(await using).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closes the session if later authorization returns an invalid expiry', async () => {
    const { guard, open, setDecision, getDecision, close } = harness();
    const id = await guard.open({ viewer, requestId: 'request-1', target, capability: 'observe-terminal', open });
    setDecision({ ...getDecision(), expiresAt: 'invalid' });
    const operation = jest.fn();
    expect(await guard.use(id!, operation)).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closes the session if source authorization becomes unavailable', async () => {
    const { guard, open, authorize, close } = harness();
    const id = await guard.open({ viewer, requestId: 'request-1', target, capability: 'observe-terminal', open });
    authorize.mockRejectedValueOnce(new Error('unavailable'));
    const operation = jest.fn();
    expect(await guard.use(id!, operation)).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith('source-authorization-unavailable');
  });
});

describe('WorkGraphCapabilitySessionGuard with v2 references', () => {
  const v2Target = { kind: 'node' as const, id: 'run-1', revisionId: 'rev-3', anchor: { kind: 'slide' as const, id: 'slide-4' } };

  function harness(capability: CollaborationCapability) {
    const decision: CollaborationCapabilityDecision = {
      decision: 'allow',
      requestState: 'accepted',
      // The persisted grant is over the node itself; it never carries a
      // revision or an anchor.
      target: { kind: 'node', id: 'run-1' },
      capability,
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      policyRevision: 'policy-1',
    };
    const authorize = jest.fn(async () => decision);
    const close = jest.fn();
    const open = jest.fn(() => ({ close }));
    const guard = new WorkGraphCapabilitySessionGuard({ authorize }, () => nowMs, () => 'session-1');
    return { guard, open, close, authorize };
  }

  it.each(['observe-terminal', 'view-run'] as const)('mints a %s session from a revision-anchored reference', async (capability) => {
    const { guard, open, authorize } = harness(capability);
    const id = await guard.open({ viewer, requestId: 'request-1', target: v2Target, capability, open });

    expect(id).toBe('session-1');
    // The revision and anchor are dropped before authorization: a capability
    // is granted over the node, not over a slide inside it.
    expect(authorize.mock.calls[0][2]).toEqual({ kind: 'node', id: 'run-1' });
    expect(await guard.use(id!, () => 'used')).toBe('used');
  });

  it('invalidates a session opened from a v2 reference by its plain target', async () => {
    const { guard, open, close } = harness('view-run');
    await guard.open({ viewer, requestId: 'request-1', target: v2Target, capability: 'view-run', open });
    await guard.invalidateTarget({ kind: 'node', id: 'run-1' }, 'revoked');

    expect(close).toHaveBeenCalledWith('revoked');
    expect(guard.activeSessionCount).toBe(0);
  });
});
