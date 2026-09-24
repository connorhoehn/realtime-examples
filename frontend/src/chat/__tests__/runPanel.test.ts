// The run beside the chat: how a run is addressed, and how its snapshot and
// definition become the panel's data.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PipelineRunSnapshot } from '@connorhoehn/realtime-modules/client/pipelines';
import {
  channelFromRunSnapshot,
  loadRunPanel,
  pipelineDefinitionUrl,
  runPagePath,
  runPanelDataFromSnapshot,
  runPanelHref,
  runSnapshotUrl,
} from '../runPanel';

afterEach(() => vi.restoreAllMocks());

const conversationPath = (c: string) => `/social/chat/c/${c}`;

describe('run addresses', () => {
  it('open beside the Activity feed when the conversation is not known, and in the conversation when it is', () => {
    expect(runPanelHref('call-transcription', 'run-9')).toBe('/social/chat?panel=run:call-transcription:run-9');
    expect(runPanelHref('call-transcription', 'run-9', { channel: 'room:design', conversationPath }))
      .toBe('/social/chat/c/room:design?panel=run:call-transcription:run-9');
    expect(runPanelHref('call-transcription', 'run-9', { channel: 'room:design', messageId: 'm-1', conversationPath }))
      .toBe('/social/chat/c/room:design?panel=run:call-transcription:run-9&jump=m-1');
    // A channel with nowhere to spell it falls back to the feed.
    expect(runPanelHref('p', 'r', { channel: 'room:design' })).toBe('/social/chat?panel=run:p:r');
  });

  it('keep the full page one click away', () => {
    expect(runPagePath('call-transcription', 'run 9')).toBe('/pipelines/call-transcription/runs/run%209');
  });
});

const snapshot = (over: Partial<PipelineRunSnapshot> = {}): PipelineRunSnapshot => ({
  status: 'completed',
  startedAt: '2026-09-10T10:00:00.000Z',
  completedAt: '2026-09-10T10:00:07.000Z',
  currentStepIds: [],
  steps: {
    trigger: { stepId: 'trigger', status: 'completed', startedAt: '2026-09-10T10:00:00.000Z', output: { lobbyName: 'dm:alice:bob', callId: 'c-1' } },
    transcribe: { stepId: 'transcribe', status: 'completed', startedAt: '2026-09-10T10:00:01.000Z', output: { words: 120 } },
    publish: { stepId: 'publish', status: 'completed', startedAt: '2026-09-10T10:00:06.000Z', output: { posted: true } },
  },
  ...over,
});

describe('channelFromRunSnapshot', () => {
  it('prefers the trigger\'s chatChannel, then maps its lobby the way the server does', () => {
    expect(channelFromRunSnapshot(snapshot({ trigger: { chatChannel: 'room:design' } }))).toBe('room:design');
    expect(channelFromRunSnapshot(snapshot({ trigger: { payload: { chatChannel: 'chat:dm:a:b' } } }))).toBe('chat:dm:a:b');
    expect(channelFromRunSnapshot(snapshot({ context: { chatChannel: 'room:x' } }))).toBe('room:x');
    // The trigger step's output names the call lobby: dm → chat:dm, room stays.
    expect(channelFromRunSnapshot(snapshot())).toBe('chat:dm:alice:bob');
    expect(channelFromRunSnapshot(snapshot({ steps: [{ stepId: 'trigger', status: 'completed', output: { lobbyName: 'room:design' } }] }))).toBe('room:design');
    expect(channelFromRunSnapshot(snapshot({ steps: [{ stepId: 'trigger', status: 'completed', output: { lobbyName: 'dmg:abc' } }] }))).toBe('chat:dmg:abc');
    expect(channelFromRunSnapshot(snapshot({ steps: {} }))).toBeUndefined();
  });
});

describe('runPanelDataFromSnapshot', () => {
  const definition = { id: 'call-transcription', name: 'Call transcription', nodes: [{ id: 'transcribe', data: { label: 'Transcribe the call' } }, { id: 'publish', data: { label: 'Post the transcript' } }] };

  it('folds a completed snapshot and its definition into the panel\'s data', () => {
    const data = runPanelDataFromSnapshot('call-transcription', 'run-9', snapshot(), definition, '/transcribe');
    expect(data).toMatchObject({
      pipelineId: 'call-transcription',
      runId: 'run-9',
      pipelineName: 'Call transcription',
      command: '/transcribe',
      status: 'completed',
      startedAt: '2026-09-10T10:00:00.000Z',
      completedAt: '2026-09-10T10:00:07.000Z',
      channel: 'chat:dm:alice:bob',
    });
    expect(data.steps.map((s) => s.id)).toEqual(['transcribe', 'publish']); // the trigger is not a step
    expect(data.steps.every((s) => s.status === 'completed')).toBe(true);
    // A step the narration tables know reads as narration; one they do not
    // reads as the definition names it; one nobody names keeps its id.
    const byId = Object.fromEntries(data.steps.map((s) => [s.id, s.label]));
    expect(byId.publish).not.toBe('publish');
    expect(byId.publish).not.toBe('Post the transcript');
    expect(byId.transcribe).not.toBe('transcribe');
    const bare = runPanelDataFromSnapshot('custom-pipe', 'r', snapshot({ steps: { zap: { stepId: 'zap', status: 'completed' }, zip: { stepId: 'zip', status: 'completed' } } }), { name: 'Custom', nodes: [{ id: 'zap', data: { label: 'Zap the thing' } }] });
    expect(Object.fromEntries(bare.steps.map((s) => [s.id, s.label]))).toEqual({ zap: 'Zap the thing', zip: 'zip' });
    expect(data.error).toBeUndefined();
  });

  it('reads a running snapshot, an instruction, and a failure', () => {
    const running = runPanelDataFromSnapshot('document-agent-edit', 'r-1', snapshot({
      status: 'running',
      completedAt: undefined,
      currentStepIds: ['apply'],
      trigger: { instruction: 'tighten the scope', chatChannel: 'room:design' },
      steps: {
        read: { stepId: 'read', status: 'completed', startedAt: '2026-09-10T10:00:00.000Z' },
        apply: { stepId: 'apply', status: 'running', startedAt: '2026-09-10T10:00:01.000Z' },
      },
    }));
    expect(running.status).toBe('running');
    expect(running.instruction).toBe('tighten the scope');
    expect(running.channel).toBe('room:design');
    expect(running.steps.map((s) => [s.id, s.status])).toEqual([['read', 'completed'], ['apply', 'running']]);
    expect(running.completedAt).toBeUndefined();

    const failed = runPanelDataFromSnapshot('document-agent-edit', 'r-2', snapshot({
      status: 'failed',
      error: { message: 'The model timed out' },
      steps: { apply: { stepId: 'apply', status: 'failed', error: { message: 'The model timed out' } } },
    }));
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/timed out/);

    const pending = runPanelDataFromSnapshot('p', 'r', { status: 'pending', steps: {} });
    expect(pending.status).toBe('received');
    expect(pending.steps).toEqual([]);
    expect(pending.pipelineName).toBeUndefined();
  });

  it('shows the document as the library reads it — no macro YAML, no title heading — and keeps each op\'s block kind', () => {
    const outline = 'title: Q3 audit plan\n#0 heading(h1): Q3 audit plan\n#1 macro(attachment): name: brief.txt\nsize: 1520\ntype: text/plain\nurl: https://x/brief.txt\n#2 paragraph: The audit covers three offices.\n#3 paragraph: (empty)';
    const data = runPanelDataFromSnapshot('document-agent-edit', 'r-3', snapshot({
      trigger: { documentId: 'doc-1', instruction: 'add a divider' },
      steps: {
        read: { stepId: 'read', status: 'completed', output: { documentId: 'doc-1', documentTitle: 'Q3 audit plan', documentOutline: outline } },
        apply: { stepId: 'apply', status: 'completed', output: { documentId: 'doc-1', applied: 3, ops: [
          { op: 'appendBlock', kind: 'horizontalRule' },
          { op: 'appendBlock', kind: 'heading', level: 2, text: 'Next steps' },
          { op: 'insertBlock', index: 1, kind: 'paragraph', text: 'Book the rooms.' },
        ] } },
      },
    }));
    expect(data.document).toEqual({ id: 'doc-1', title: 'Q3 audit plan', snippet: 'The audit covers three offices.' });
    expect(data.document?.snippet).not.toMatch(/size: 1520|text\/plain|Q3 audit plan/);
    expect(data.ops).toEqual([
      { op: 'appendBlock', kind: 'horizontalRule' },
      { op: 'appendBlock', kind: 'heading', level: 2, text: 'Next steps' },
      { op: 'insertBlock', index: 1, kind: 'paragraph', text: 'Book the rooms.' },
    ]);
  });

  it('names a deck-revise run\'s presentation and the revision it wrote, with what was measured', () => {
    const write = (output: Record<string, unknown>) => runPanelDataFromSnapshot('deck-revise', 'r-4', {
      status: 'completed',
      trigger: { documentId: 'deck-1', instruction: 'Remove one bullet' },
      steps: { write: { stepId: 'write', status: 'completed', output } },
    });
    const written = write({
      documentId: 'deck-1', written: true, revisionId: 'v2', baseRevisionId: 'v1', facts: ['Bullets: 3 → 2 bullets'],
      artifacts: [{ artifactId: 'deck-1', kind: 'presentation', revisionId: 'v2', slideCount: 5, title: 'audit-l25-release-plan' }],
    });
    expect(written.document).toEqual({ id: 'deck-1', title: 'audit-l25-release-plan', snippet: 'v2 written from v1 · 5 slides · Bullets: 3 → 2 bullets' });
    const unchanged = write({ documentId: 'deck-1', written: false, revisionId: null, baseRevisionId: 'v2' });
    expect(unchanged.document?.snippet).toBe('Nothing changed from v2');
  });
});

describe('loadRunPanel', () => {
  it('reads the snapshot and the definition with the bearer, and caches the definition', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/runs/')) return new Response(JSON.stringify(snapshot()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ id: 'call-transcription', name: 'Call transcription', nodes: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const load = loadRunPanel({ apiBaseUrl: 'http://api.test', idToken: 'tok', commandFor: () => '/transcribe' });
    const data = await load({ kind: 'run', id: 'call-transcription:run 9' });
    expect(data.pipelineName).toBe('Call transcription');
    expect(data.command).toBe('/transcribe');
    const calls = fetchMock.mock.calls.map((c) => [String(c[0]), (c[1] as RequestInit | undefined)?.headers] as const);
    expect(calls.map(([u]) => u).sort()).toEqual([
      pipelineDefinitionUrl('http://api.test', 'call-transcription'),
      runSnapshotUrl('http://api.test', 'call-transcription', 'run 9'),
    ]);
    expect(runSnapshotUrl('http://api.test', 'call-transcription', 'run 9')).toBe('http://api.test/api/pipelines/call-transcription/runs/run%209');
    for (const [, headers] of calls) expect((headers as Record<string, string>).Authorization).toBe('Bearer tok');

    // The second read re-asks for the snapshot only.
    await load({ kind: 'run', id: 'call-transcription:run 9' });
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/runs/'))).toHaveLength(2);
    expect(fetchMock.mock.calls.filter((c) => !String(c[0]).includes('/runs/'))).toHaveLength(1);
  });

  it('surfaces a missing run as the panel\'s error, and shows a run whose definition cannot be read', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/runs/')) return new Response('{}', { status: url.includes('gone') ? 404 : 200, headers: { 'Content-Type': 'application/json' } });
      return new Response('nope', { status: 500 });
    });
    const load = loadRunPanel({ apiBaseUrl: 'http://api.test', idToken: null });
    await expect(load({ kind: 'run', id: 'p:gone' })).rejects.toThrow(/no longer exists/);
    const data = await load({ kind: 'run', id: 'p:r' });
    expect(data).toMatchObject({ pipelineId: 'p', runId: 'r', status: 'received', steps: [] });
    await expect(load({ kind: 'run', id: 'broken' })).rejects.toThrow(/Not a run/);
  });
});

describe('run panel step order (library stepsFromSnapshot, NFR #158)', () => {
  it("lists a deck-revise run's steps in the pipeline's order, without the trigger, when the row has no start times", async () => {
    const { runPanelDataFromSnapshot } = await import('../runPanel');
    const snap = { status: 'completed', steps: Object.fromEntries(['trigger', 'check', 'load', 'propose', 'write'].map((id) => [id, { status: 'completed' }])) };
    const definition = {
      nodes: [
        { id: 'trigger', type: 'trigger' }, { id: 'load' }, { id: 'propose' }, { id: 'check' }, { id: 'write' },
      ],
      edges: [
        { source: 'trigger', target: 'load' }, { source: 'load', target: 'propose' },
        { source: 'propose', target: 'check' }, { source: 'check', target: 'write' },
      ],
    };
    const ids = (d?: typeof definition) => runPanelDataFromSnapshot('deck-revise', 'r1', snap, d).steps.map((s) => s.id);
    expect(ids(definition)).toEqual(['load', 'propose', 'check', 'write']);
    expect(ids()).toEqual(['check', 'load', 'propose', 'write']);
  });
});
