import PipelineService = require('../src/services/pipeline-service');
import { RunMetaStore, RunChannelAuthorizer, type PlatformRunAccess } from '../src/pipeline-bridge/run-access';

// Loop 29c / NFR #176: pipeline-service frames that NAME a run (getRun,
// getHistory, cancel, resumeFromStep, resolveBreakpoint, resolveApproval)
// were answered for any socket. Now: read for snapshots/history (owner or a
// reader of the run's document), owner for cancel/resume/breakpoint, and the
// approval takes the socket's identity, never the payload's decidedBy.

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

/** run-1 is dev-connor's, on doc-1, which dev-alice can read; dev-frank is a stranger. */
const platform: PlatformRunAccess = {
  authorize: async (body) => {
    const readers = new Set(['dev-connor', 'dev-alice']);
    if (body.runId === 'run-1') return { allow: readers.has(body.userId), ownerId: 'dev-connor', documentId: 'doc-1' };
    return { allow: false, reason: 'run not known here' };
  },
};

function harness(opts: { approvalAuthz?: any } = {}) {
  const users: Record<string, any> = {
    connor: { userId: 'dev-connor', orgId: 'org' },
    alice: { userId: 'dev-alice', orgId: 'org' },
    frank: { userId: 'dev-frank', orgId: 'org' },
    anon: undefined,
  };
  const inbox: Record<string, any[]> = {};
  const router = {
    getClientData: (id: string) => ({ userContext: users[id] }),
    sendToClient: (id: string, msg: any) => { (inbox[id] ??= []).push(msg); },
    subscribeToChannel: async () => true,
    unsubscribeFromChannel: async () => {},
  };
  const module = {
    getRun: jest.fn(async (runId: string) => ({ runId })),
    getHistory: jest.fn(async () => []),
    resumeFromStep: jest.fn(async () => {}),
    resolveBreakpoint: jest.fn(),
  };
  const cancelHandler = jest.fn(async () => {});
  const resolveApprovalHandler = jest.fn(async () => {});
  const service = new PipelineService(router as any, quiet as any, null as any, {
    pipelineModule: module, cancelHandler, resolveApprovalHandler, ...(opts.approvalAuthz ? { approvalAuthz: opts.approvalAuthz } : {}),
  } as any);
  service.sendToClient = (id: string, msg: any) => router.sendToClient(id, msg);
  service.runAccess = new RunChannelAuthorizer(new RunMetaStore(null), platform);
  const errors = (id: string) => (inbox[id] ?? []).filter((f) => f.type === 'error' || f.error);
  return { service, module, cancelHandler, resolveApprovalHandler, inbox, errors };
}

const prevSkip = process.env.SKIP_AUTH;
beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

describe('pipeline-service run actions — NFR #176', () => {
  it('getRun / getHistory: owner and document reader answered; stranger and anonymous refused', async () => {
    const h = harness();
    await h.service.handleAction('connor', 'getRun', { runId: 'run-1' });
    await h.service.handleAction('alice', 'getHistory', { runId: 'run-1' });
    expect(h.module.getRun).toHaveBeenCalledTimes(1);
    expect(h.module.getHistory).toHaveBeenCalledTimes(1);
    await h.service.handleAction('frank', 'getRun', { runId: 'run-1' });
    await h.service.handleAction('frank', 'getHistory', { runId: 'run-1' });
    await h.service.handleAction('anon', 'getRun', { runId: 'run-1' });
    await h.service.handleAction('connor', 'getRun', { runId: 'run-unknown' });
    expect(h.module.getRun).toHaveBeenCalledTimes(1);
    expect(h.module.getHistory).toHaveBeenCalledTimes(1);
    expect(h.errors('frank').length).toBe(2);
    expect(h.errors('anon').length).toBe(1);
  });

  it('cancel / resumeFromStep / resolveBreakpoint: the owner only — a reader is refused too', async () => {
    const h = harness();
    for (const who of ['alice', 'frank', 'anon']) {
      await h.service.handleAction(who, 'cancel', { runId: 'run-1' });
      await h.service.handleAction(who, 'resumeFromStep', { runId: 'run-1', fromNodeId: 'n1' });
      await h.service.handleAction(who, 'resolveBreakpoint', { runId: 'run-1', stepId: 's1' });
    }
    expect(h.cancelHandler).not.toHaveBeenCalled();
    expect(h.module.resumeFromStep).not.toHaveBeenCalled();
    expect(h.module.resolveBreakpoint).not.toHaveBeenCalled();
    await h.service.handleAction('connor', 'cancel', { runId: 'run-1' });
    await h.service.handleAction('connor', 'resumeFromStep', { runId: 'run-1', fromNodeId: 'n1' });
    await h.service.handleAction('connor', 'resolveBreakpoint', { runId: 'run-1', stepId: 's1' });
    expect(h.cancelHandler).toHaveBeenCalledWith('run-1');
    expect(h.module.resumeFromStep).toHaveBeenCalledTimes(1);
    expect(h.module.resolveBreakpoint).toHaveBeenCalledTimes(1);
  });

  it('resolveApproval: a stranger naming another user as decidedBy is refused; the owner records as themself', async () => {
    const h = harness({ approvalAuthz: async () => true });
    await h.service.handleAction('frank', 'resolveApproval', { runId: 'run-1', stepId: 's1', decision: 'approve', decidedBy: 'dev-connor' });
    await h.service.handleAction('anon', 'resolveApproval', { runId: 'run-1', stepId: 's1', decision: 'approve', decidedBy: 'dev-connor' });
    expect(h.resolveApprovalHandler).not.toHaveBeenCalled();
    await h.service.handleAction('connor', 'resolveApproval', { runId: 'run-1', stepId: 's1', decision: 'approve', decidedBy: 'dev-someone-else' });
    expect(h.resolveApprovalHandler).toHaveBeenCalledWith('run-1', 's1', 'dev-connor', 'approve', undefined);
  });
});
