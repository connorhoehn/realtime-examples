import { describe, expect, it, vi } from 'vitest';
import { parsePhotoCommand, photoAssistantStatus } from '../PhotoAssistantComposerDock';
import { settleRun } from '../../../hooks/usePhotoAssistantRun';

describe('photo assistant', () => {
  it('parses the command, dropping Agent mode’s /agent prefix', () => {
    expect(parsePhotoCommand('/agent Lift the shadows')).toEqual({ command: null, instruction: 'Lift the shadows' });
    expect(parsePhotoCommand('/agent /crop tighter')).toEqual({ command: 'crop', instruction: 'tighter' });
    expect(parsePhotoCommand('/adjust  Warmer')).toEqual({ command: 'adjust', instruction: 'Warmer' });
  });

  it('settles a run from its snapshot: proposal, the step’s own failure, or still going', () => {
    const done = settleRun('r1', { status: 'completed', steps: { propose: { status: 'completed', output: { proposedOps: [{ kind: 'shadows', amount: 40, maskId: 'people' }], changes: [{ kind: 'shadows', amount: 40, maskId: 'people' }], changedKinds: ['shadows'], summary: 'Lifted' } } } });
    expect(done && 'result' in done && done.result.proposedOps).toHaveLength(1);
    expect(settleRun('r1', { status: 'failed', steps: { propose: { status: 'failed', error: 'Model unavailable: breaker open' } } })).toEqual({ error: 'Model unavailable: breaker open' });
    expect(settleRun('r1', { status: 'running', steps: { propose: { status: 'running' } } })).toBeNull();
  });

  it('says what the run is doing, with the model’s reason on failure', () => {
    const open = vi.fn();
    expect(photoAssistantStatus({ phase: 'failed', error: 'Model unavailable: breaker open', result: null, runId: 'r1' }, null, open)).toMatchObject({ tone: 'danger', text: 'Model unavailable: breaker open' });
    const ok = photoAssistantStatus({ phase: 'done', error: null, runId: 'r1', result: { runId: 'r1', proposedOps: [], changes: [{ kind: 'shadows', amount: 1 }, { kind: 'contrast', value: 1.1 }] as never, changedKinds: [], summary: 'Lifted.' } }, null, open);
    expect(ok?.text).toBe('Preview · 2 suggested changes — Lifted. Keep or discard on the right.');
    ok?.action?.onSelect();
    expect(open).toHaveBeenCalledWith('r1');
  });
});
