import { describe, expect, it, vi } from 'vitest';
import {
  ASK_UNAVAILABLE_LABEL,
  sharingClause,
  UNAVAILABLE_ASK,
  draftTranscriptQuestion,
  workActivityPaneDetail,
} from '../panes';
import { workActivityData } from '../activity';
import type { WorkActivityV2Input } from '../activity';
import type { ViewerWorkEdge, ViewerWorkNode } from '../contracts';

const NOW = Date.parse('2026-09-21T14:45:00.000Z');
const ZONE = 'America/New_York';

function node(partial: Partial<ViewerWorkNode> & Pick<ViewerWorkNode, 'id' | 'kind' | 'title'>): ViewerWorkNode {
  return {
    status: 'idle',
    disclosure: 'summary',
    updatedAt: '2026-09-21T14:30:00.000Z',
    capabilities: [],
    ...partial,
  };
}

function edge(partial: Partial<ViewerWorkEdge> & Pick<ViewerWorkEdge, 'id' | 'fromId' | 'toId'>): ViewerWorkEdge {
  return {
    relation: 'produced',
    status: 'running',
    disclosure: 'summary',
    updatedAt: '2026-09-21T14:40:00.000Z',
    capabilities: [],
    ...partial,
  };
}

const meeting = node({
  id: 'meeting',
  kind: 'meeting',
  title: 'Planning sync',
  startedAt: '2026-09-21T12:30:00.000Z',
  endedAt: '2026-09-21T13:00:00.000Z',
});
const transcript = node({ id: 'transcript', kind: 'transcript', title: 'Planning sync transcript', startedAt: '2026-09-21T12:30:00.000Z', endedAt: '2026-09-21T13:00:00.000Z' });
const plan = node({ id: 'plan', kind: 'document', title: 'Release plan', description: 'Revision 6' });
const agent = node({ id: 'agent', kind: 'agent', title: 'Generate Sprint review', status: 'running' });
const deck = node({ id: 'deck', kind: 'document', title: 'Sprint review', status: 'running' });
const workItem = node({ id: 'work-144', kind: 'task', title: 'WORK-144', description: 'Gateway · Coverage checks' });
const terminal = node({ id: 'terminal', kind: 'terminal', title: 'Cloud terminal', status: 'running', startedAt: '2026-09-21T13:15:00.000Z' });

const nodes = [meeting, transcript, plan, agent, deck, workItem, terminal];
const nodesById = new Map(nodes.map((item) => [item.id, item]));
const edges = [
  edge({ id: 'e-meeting-transcript', fromId: 'meeting', toId: 'transcript' }),
  edge({ id: 'e-transcript-agent', fromId: 'transcript', toId: 'agent' }),
  edge({ id: 'e-plan-agent', fromId: 'plan', toId: 'agent' }),
  edge({ id: 'e-agent-deck', fromId: 'agent', toId: 'deck' }),
  edge({ id: 'e-work-terminal', fromId: 'work-144', toId: 'terminal' }),
];

// The default reader is somebody else looking at this person's graph, which
// is the case every "Shared with you" clause below is about.
const pane = (target: ViewerWorkNode, extra: Partial<Parameters<typeof workActivityPaneDetail>[0]> = {}) =>
  workActivityPaneDetail({ node: target, nodesById, edges, timezone: ZONE, ownedByViewer: false, ...extra });

describe('per-kind detail panes', () => {
  it('adds the deck\'s own heading to the subtitle when the server sends one (NFR #93)', () => {
    const artifact = { mediaKind: 'presentation' as const, heading: 'Audit E2E', revisions: [] };
    expect(pane(deck, { artifact: { revisions: [], mediaKind: 'presentation' }, authorized: { nodeId: 'deck', artifact } }).subtitle)
      .toBe('Presentation · Titled “Audit E2E” · Shared with you');
    // A heading that only restates the title (the server should not send it) still says nothing.
    expect(pane(deck, { authorized: { nodeId: 'deck', artifact: { ...artifact, heading: 'sprint-review' } } }).subtitle)
      .toBe('Document · Shared with you');
  });

  it('names the kind and the sharing state in the subtitle, and Running for a live process', () => {
    expect(pane(deck).subtitle).toBe('Document · Shared with you');
    expect(pane(deck, { artifact: { revisions: [], mediaKind: 'presentation' } }).subtitle)
      .toBe('Presentation · Shared with you');
    expect(pane(transcript).subtitle).toBe('Meeting transcript · Shared with you');
    expect(pane(meeting).subtitle).toBe('Meeting transcript · Shared with you');
    expect(pane(workItem).subtitle).toBe('Work item · Shared with you');
    // A run is named by the agent carrying it out, which is who you would ask;
    // with no agent line it is its kind — the header already says the title.
    expect(pane(agent).subtitle).toBe('Agent · Running');
    expect(pane(agent, { authorized: { nodeId: 'agent', lines: ['Presentation agent · 3 tools'] } }).subtitle)
      .toBe('Presentation agent · Running');
    expect(pane(terminal).subtitle).toBe('Cloud terminal · Running');
    // A step with no agent line is named by its own title, which the header
    // already says: the subtitle falls back to the kind, and a waiting step
    // is "Waiting", never "Running" under a banner that says waiting.
    const step = { ...agent, id: 'step', title: 'Save the new revision', status: 'completed' as const };
    expect(pane(step).subtitle).toBe('Agent · Shared with you');
    expect(pane(step).banner.title).toBe('Save the new revision finished');
    const waiting = { ...agent, id: 'wait', title: 'Save the new revision', status: 'waiting' as const };
    expect(pane(waiting).subtitle).toBe('Agent · Waiting');
    // NFR #126: with the reason on the detail, the pane says why it waits —
    // the library's words — and the card gets the reason for its chip.
    const atWrite = pane(waiting, { authorized: { nodeId: 'wait', pause: { reason: 'paused_at_breakpoint', step: 'write' } } });
    expect(atWrite.subtitle).toBe('Agent · Paused at write');
    expect(atWrite.banner.title).toBe('Save the new revision paused at write');
    expect(atWrite.pause).toEqual({ reason: 'paused_at_breakpoint', step: 'write' });
    expect(pane(waiting, { authorized: { nodeId: 'wait', pause: { reason: 'awaiting_approval' } } }).subtitle).toBe('Agent · Needs approval');
    // "<pipeline> · <instruction>": the pipeline runs it, so the pipeline names it.
    const edit = { ...agent, id: 'edit', title: 'Presentation edit · Make this bullet name who owns the rollback, briefly', status: 'completed' as const };
    expect(pane(edit).subtitle).toBe('Presentation edit · Shared with you');
    expect(pane(edit).banner.title).toBe('Presentation edit finished');
  });

  it('lists inputs and sources from supplied edges only, never from same-person-same-day', () => {
    const sections = pane(agent).sections!;
    expect(sections.inputs).toEqual(['Planning sync transcript', 'Release plan']);
    expect(sections.sources?.map((source) => source.title)).toEqual(['Planning sync transcript', 'Release plan']);
    expect(sections.sources?.[0]).toMatchObject({
      id: 'transcript',
      // Times are rendered in the person's own zone, not the browser's.
      meta: 'Meeting transcript · 08:30–09:00',
      selection: { kind: 'node', id: 'transcript' },
    });
    expect(sections.sources?.[1].meta).toBe('Document · Revision 6');
    // A node with no incoming edge claims no inputs at all.
    expect(pane(meeting).sections?.inputs).toBeUndefined();
  });

  it('badges an unstarted meeting "Scheduled" but leaves a meeting that has happened alone', () => {
    const scheduled = node({ id: 'scheduled-meeting', kind: 'meeting', title: 'Roadmap review' });
    expect(pane(scheduled).badge).toBe('Scheduled');
    // The fixture meeting already carries startedAt/endedAt, so even with the
    // same 'idle' default status it has run its course and gets no badge.
    expect(pane(meeting).badge).toBeUndefined();
  });

  it('gives the cloud terminal its work item from the task wired into it', () => {
    expect(pane(terminal).sections?.workItem).toEqual({
      id: 'work-144',
      title: 'WORK-144',
      meta: 'Work item · Gateway · Coverage checks',
      selection: { kind: 'node', id: 'work-144' },
    });
    const banner = pane(terminal).banner!;
    expect(banner.tone).toBe('info');
    expect(banner.title).toBe('Cloud terminal running');
    expect(banner.description).toBe('Session started 09:15 · Shared with you');
  });

  it('shows the v2 tool list and nothing when the snapshot sent none', () => {
    expect(pane(agent, { tools: ['Slides', 'Charts', 'Files'] }).sections?.tools)
      .toEqual(['Slides', 'Charts', 'Files']);
    expect(pane(agent).sections?.tools).toBeUndefined();
  });

  it('banners a generating revision without implying it has landed', () => {
    const banner = pane(deck, {
      artifact: {
        mediaKind: 'presentation',
        revisions: [
          { id: 'v1', label: 'v1', createdAt: '2026-09-21T12:00:00.000Z' },
          { id: 'v2', label: 'v2', createdAt: '2026-09-21T13:00:00.000Z' },
        ],
        pending: { id: 'v3', label: 'v3', status: 'generating' },
      },
    }).banner!;
    expect(banner).toEqual({
      tone: 'info',
      title: 'Generating v3',
      description: 'v2 is available to review while the agent works',
    });
  });

  it('banners a ready revision without repeating the deck name the header says', () => {
    const banner = pane({ ...deck, status: 'completed' }, {
      artifact: { mediaKind: 'presentation', revisions: [{ id: 'v4', label: 'v4', createdAt: '2026-09-21T13:00:00.000Z' }] },
    }).banner!;
    expect(banner).toEqual({ tone: 'success', title: 'v4 ready' });
  });

  it('banners a failed revision as an error that still offers the available one', () => {
    const banner = pane(deck, {
      artifact: {
        mediaKind: 'presentation',
        revisions: [{ id: 'v2', label: 'v2', createdAt: '2026-09-21T13:00:00.000Z' }],
        pending: { id: 'v3', label: 'v3', status: 'failed' },
      },
    }).banner!;
    expect(banner.tone).toBe('error');
    expect(banner.title).toBe('v3 failed');
    expect(banner.description).toBe('v2 is still available · inspect run');
  });

  it('prefers the run’s own failure message over the generic line', () => {
    const banner = pane(deck, {
      artifact: {
        revisions: [{ id: 'v2', label: 'v2', createdAt: '2026-09-21T13:00:00.000Z' }],
        pending: { id: 'v3', label: 'v3', status: 'failed', message: 'Slide renderer timed out' },
      },
    }).banner!;
    expect(banner.description).toBe('Slide renderer timed out');
  });

  it('reports transcript Ask as unavailable rather than answering from nothing', async () => {
    // Tabs belong to a node that HAS a transcript: a meeting whose transcript
    // lives on its own node gets none, rather than an Ask tab that denies a
    // transcript which is shared one card away.
    expect(pane(transcript).transcript).toBeUndefined();
    expect(pane(meeting).transcript).toBeUndefined();

    const detail = pane(transcript, { authorized: { nodeId: 'transcript', transcript: { segments: [], askEnabled: false } } });
    expect(detail.transcript?.segments).toEqual([]);
    expect(detail.transcript?.ask).toBe(UNAVAILABLE_ASK);
    expect(detail.transcript?.ask?.enabled).toBe(false);
    expect(detail.transcript?.ask?.unavailableLabel).toBe(ASK_UNAVAILABLE_LABEL);
    // The callback exists because the contract requires one, and it refuses.
    await expect(detail.transcript!.ask!.onAsk('anything for me?')).rejects.toThrow(ASK_UNAVAILABLE_LABEL);
    expect(detail.note).toContain('a capability this viewer does not hold');
    expect(detail.banner).toEqual({
      tone: 'success',
      title: 'Transcript ready',
      description: 'Planning sync transcript · 08:30–09:00',
    });
    // Only a transcript or meeting pane offers Ask at all.
    expect(pane(deck).transcript).toBeUndefined();
  });
});

describe('pane details reach the presentation through both adapter paths', () => {
  it('describes every v1 effort member without inventing artifact data', () => {
    const data = workActivityData({ nodes, edges, now: NOW, timezone: ZONE });
    const detail = data.details.agent;
    expect(detail.subtitle).toBe('Agent · Running');
    expect(detail.sections?.inputs).toEqual(['Planning sync transcript', 'Release plan']);
    expect(detail.banner?.title).toBe('Generate Sprint review running');
    expect(detail.artifact).toBeUndefined();
  });

  it('keeps the v2 artifact, tools and media kind alongside the derived pane chrome', () => {
    const v2: WorkActivityV2Input = {
      efforts: [{
        id: 'effort',
        anchorNodeId: 'deck',
        title: 'Sprint review',
        nodeIds: ['deck', 'agent', 'transcript', 'plan'],
        edgeIds: ['e-agent-deck', 'e-transcript-agent', 'e-plan-agent'],
        contextNodeIds: [],
      }],
      details: [{
        nodeId: 'deck',
        tools: ['Slides'],
        artifact: {
          mediaKind: 'presentation',
          revisions: [{
            id: 'v2',
            label: 'v2',
            createdAt: '2026-09-21T13:00:00.000Z',
            anchors: [
              { kind: 'slide', id: 'slide-1', label: '1. Agenda' },
              { kind: 'slide', id: 'slide-4', label: '4. Release readiness' },
            ],
          }],
          pending: {
            revisionId: 'v3', attemptId: 'a1', label: 'v3', status: 'generating',
            startedAt: '2026-09-21T14:40:00.000Z', updatedAt: '2026-09-21T14:44:00.000Z',
          },
        },
      }],
      temporal: {
        mode: 'live',
        observedAt: '2026-09-21T14:45:00.000Z',
        coverage: { from: '2026-09-21T00:00:00.000Z', through: '2026-09-21T14:45:00.000Z', complete: true },
      },
    };
    const detail = workActivityData({ nodes, edges, v2, now: NOW, timezone: ZONE, ownedByViewer: false }).details.deck;
    expect(detail.subtitle).toBe('Presentation · Shared with you');
    expect(detail.banner).toEqual({
      tone: 'info',
      title: 'Generating v3',
      description: 'v2 is available to review while the agent works',
    });
    expect(detail.tools).toEqual(['Slides']);
    // 1-based, because the pane prints "Slide 4 of 12".
    expect(detail.artifact?.revisions[0].slides).toEqual([
      { id: 'slide-1', index: 1, title: '1. Agenda' },
      { id: 'slide-4', index: 2, title: '4. Release readiness' },
    ]);
    expect(detail.sections?.sources?.map((source) => source.title)).toEqual(['Generate Sprint review']);
  });
});

describe('the failed and generating edge, and the effort clause', () => {
  const v2 = (status: 'generating' | 'failed'): WorkActivityV2Input => ({
    efforts: [{
      id: 'effort',
      anchorNodeId: 'deck',
      title: 'Sprint review',
      nodeIds: ['deck', 'agent', 'transcript'],
      edgeIds: ['e-agent-deck', 'e-transcript-agent'],
      contextNodeIds: [],
    }],
    details: [{
      nodeId: 'deck',
      artifact: {
        mediaKind: 'presentation',
        revisions: [{ id: 'v2', label: 'v2', createdAt: '2026-09-21T13:00:00.000Z' }],
        pending: {
          revisionId: 'v3', attemptId: 'a1', label: 'v3', status,
          startedAt: '2026-09-21T14:40:00.000Z', updatedAt: '2026-09-21T14:44:00.000Z',
        },
      },
    }],
  });

  it('labels only the edge the attempt is actually on', () => {
    const data = workActivityData({ nodes, edges, v2: v2('generating'), now: NOW, timezone: ZONE });
    expect(data.edgeLabels).toEqual({ 'e-agent-deck': 'generating' });
    expect(data.failedEdgeIds).toEqual([]);
    expect(data.efforts[0].subtitle).toBe('v3 generating · v2 available');
  });

  it('marks the edge failed when the attempt failed, and says so in the frame clause', () => {
    const data = workActivityData({ nodes, edges, v2: v2('failed'), now: NOW, timezone: ZONE });
    expect(data.edgeLabels).toEqual({ 'e-agent-deck': 'failed' });
    expect(data.failedEdgeIds).toEqual(['e-agent-deck']);
    expect(data.efforts[0].subtitle).toBe('v3 failed · v2 available');
  });

  it('labels no edge at all on the v1 path, where no attempt evidence exists', () => {
    const data = workActivityData({ nodes, edges, now: NOW, timezone: ZONE });
    expect(data.edgeLabels).toEqual({});
    expect(data.failedEdgeIds).toEqual([]);
  });
});

describe('asking a transcript', () => {
  const ask = (askTranscript?: (nodeId: string, question: string) => Promise<{ text: string }>) =>
    workActivityPaneDetail({
      node: transcript,
      nodesById,
      edges,
      timezone: ZONE,
      authorized: { transcript: { segments: [], askEnabled: true } },
      ...(askTranscript ? { askTranscript } : {}),
    }).transcript?.ask;

  it('is live only when the viewer holds the capability and the host has a query', async () => {
    const askTranscript = vi.fn().mockResolvedValue({ text: 'Before noon.' });
    const live = ask(askTranscript)!;
    expect(live.enabled).toBe(true);
    expect(live.placeholder).toBe('Anything for me?');
    await live.onAsk('when?');
    expect(askTranscript).toHaveBeenCalledWith('transcript', 'when?');
  });

  it('refuses when the host has no query, even though the capability is held', async () => {
    expect(ask()?.enabled).toBe(false);
    await expect(ask()!.onAsk('when?')).rejects.toThrow(ASK_UNAVAILABLE_LABEL);
  });

  it('refuses when the capability is not held, even though a query exists', async () => {
    const detail = workActivityPaneDetail({
      node: transcript,
      nodesById,
      edges,
      timezone: ZONE,
      authorized: { transcript: { segments: [], askEnabled: false } },
      askTranscript: vi.fn(),
    });
    expect(detail.transcript?.ask?.enabled).toBe(false);
    expect(detail.note).toContain('a capability this viewer does not hold');
  });
});

describe('what a card lists as its inputs', () => {
  it('names each upstream item once, however many revisions of it there are', () => {
    const rev1 = node({ id: 'rev-1', kind: 'change', title: 'Sprint review · revision' });
    const rev2 = node({ id: 'rev-2', kind: 'change', title: 'Sprint review · revision' });
    const byId = new Map([...nodesById, [rev1.id, rev1], [rev2.id, rev2]]);
    const detail = workActivityPaneDetail({
      node: deck,
      nodesById: byId,
      edges: [
        ...edges,
        edge({ id: 'e-rev1', fromId: 'rev-1', toId: 'deck', relation: 'edited' }),
        edge({ id: 'e-rev2', fromId: 'rev-2', toId: 'deck', relation: 'edited' }),
      ],
      timezone: ZONE,
    });
    // A document pane lists neither: it is not a run and has no artifact here.
    expect(detail.sections?.inputs).toBeUndefined();
    expect(detail.sections?.sources).toBeUndefined();

    // A run's pane does list them, de-duplicated by label because the renderer
    // keys the chips by it — two revisions of one document share a title.
    const runDetail = workActivityPaneDetail({
      node: agent,
      nodesById: byId,
      edges: [
        ...edges,
        edge({ id: 'e-rev1-agent', fromId: 'rev-1', toId: 'agent', relation: 'edited' }),
        edge({ id: 'e-rev2-agent', fromId: 'rev-2', toId: 'agent', relation: 'edited' }),
      ],
      timezone: ZONE,
    });
    expect(runDetail.sections?.inputs).toEqual([
      'Planning sync transcript', 'Release plan', 'Sprint review · revision',
    ]);
    // Source rows are per node, so both survive — they open different things.
    expect(runDetail.sections?.sources?.map((s) => s.id)).toEqual(['transcript', 'plan', 'rev-1', 'rev-2']);
  });
});

describe('the pane a run opens', () => {
  const running = node({ id: 'run', kind: 'run', title: 'Generate presentation', status: 'running', startedAt: '2026-09-21T13:15:00.000Z', capabilities: ['view-run'] });
  const failed = { ...running, status: 'error' as const };
  const deckArtifact = {
    mediaKind: 'presentation' as const,
    revisions: [{ id: 'v1', label: 'v1', createdAt: '2026-09-21T12:00:00.000Z' }, { id: 'v2', label: 'v2', createdAt: '2026-09-21T13:00:00.000Z' }],
    pending: { id: 'v3', label: 'v3', status: 'generating' as const },
  };
  const runEdges = [edge({ id: 'e-run-deck', fromId: 'run', toId: 'deck', relation: 'produced' })];
  const runPane = (target: ViewerWorkNode, extra: Partial<Parameters<typeof workActivityPaneDetail>[0]> = {}) =>
    workActivityPaneDetail({
      node: target,
      nodesById: new Map([...nodesById, [target.id, target]]),
      edges: runEdges,
      timezone: ZONE,
      authorized: { nodeId: 'run', summary: 'Creating the next revision of Sprint review', lines: ['Presentation agent · 3 tools'] },
      artifactOf: (id) => (id === 'deck' ? deckArtifact : undefined),
      ...extra,
    });

  it('says a finished run finished — the pane used to open on "Pipeline run" with no status', () => {
    const done = { ...running, title: 'Pipeline run', status: 'completed' as const, endedAt: '2026-09-21T13:40:00.000Z' };
    const detail = runPane(done, { authorized: { nodeId: 'run', lines: ['Presentation agent · 2 tools'] } });
    expect(detail.banner?.tone).toBe('success');
    expect(detail.banner?.title).toBe('Presentation agent finished');
    expect(detail.banner?.description).toMatch(/^Finished \d{2}:\d{2}$/);
  });

  it('names the agent, says what it is doing, and keeps the session time out of it', () => {
    const detail = runPane(running);
    expect(detail.subtitle).toBe('Presentation agent · Running');
    expect(detail.banner).toEqual({
      tone: 'info',
      title: 'Presentation agent running',
      description: 'Creating the next revision of Sprint review',
    });
    // The prototype does not put "Session started …" in this banner.
    expect(detail.banner?.description).not.toContain('Session started');
  });

  it('reports a failure as the agent’s, with the reason the source gave', () => {
    const detail = runPane(failed);
    expect(detail.subtitle).toBe('Presentation agent · Failed');
    expect(detail.banner?.tone).toBe('error');
    expect(detail.banner?.title).toBe('Presentation agent failed');
    expect(detail.banner?.description).toBe('Creating the next revision of Sprint review');
  });

  it('offers the revision that IS available, at that exact revision', () => {
    expect(runPane(running).actions).toEqual([
      { id: 'inspect-available', label: 'Inspect available v2', selection: { kind: 'node', id: 'deck', revisionId: 'v2' } },
    ]);
  });

  it('offers Stop run on a live run the viewer may look at, through the same exchange as Open run — never on a finished one or without the capability', () => {
    const onOpenNode = vi.fn();
    const onStopRun = vi.fn();
    const live = runPane(running, { onOpenNode, onStopRun }).actions ?? [];
    expect(live.map((action) => action.id)).toEqual(['inspect-available', 'inspect-run', 'stop-run']);
    expect(live[2].label).toBe('Stop run');
    live[2].onSelect?.();
    expect(onStopRun).toHaveBeenCalledWith('run');
    expect(onOpenNode).not.toHaveBeenCalled();
    const waiting = runPane({ ...running, status: 'waiting' }, { onOpenNode, onStopRun }).actions ?? [];
    expect(waiting.map((action) => action.id)).toContain('stop-run');
    const ended = runPane(failed, { onOpenNode, onStopRun }).actions ?? [];
    expect(ended.map((action) => action.id)).not.toContain('stop-run');
    const stopped = runPane({ ...running, endedAt: '2026-09-21T13:20:00.000Z' }, { onOpenNode, onStopRun }).actions ?? [];
    expect(stopped.map((action) => action.id)).not.toContain('stop-run');
    const unauthorized = runPane({ ...running, capabilities: [] }, { onOpenNode, onStopRun }).actions ?? [];
    expect(unauthorized.map((action) => action.id)).not.toContain('stop-run');
    const noHandler = runPane(running, { onOpenNode }).actions ?? [];
    expect(noHandler.map((action) => action.id)).not.toContain('stop-run');
  });

  it('offers Open run on every run the viewer may look at — a finished edit too, not only a failure', async () => {
    const onOpenNode = vi.fn();
    const withCapability = runPane(failed, { onOpenNode }).actions ?? [];
    expect(withCapability.map((action) => action.id)).toEqual(['inspect-available', 'inspect-run']);
    expect(withCapability[1].label).toBe('Open run');
    withCapability[1].onSelect?.();
    expect(onOpenNode).toHaveBeenCalledWith('run');

    const withoutCapability = runPane({ ...failed, capabilities: [] }, { onOpenNode }).actions ?? [];
    expect(withoutCapability.map((action) => action.id)).toEqual(['inspect-available']);
    expect((runPane(running, { onOpenNode }).actions ?? []).map((a) => a.id)).toEqual(['inspect-available', 'inspect-run']);
    expect((runPane({ ...running, status: 'completed' }, { onOpenNode }).actions ?? []).map((a) => a.id)).toEqual(['inspect-available', 'inspect-run']);
  });

  it('opens the deck AT the revision the edit wrote — the server names it on the work item — not at the head', () => {
    const edit = runPane({ ...running, status: 'completed' }, {
      authorized: { nodeId: 'run', summary: 'Wrote v1 of Sprint review', workItem: { nodeId: 'deck', label: 'Sprint review', meta: 'v1' } },
    });
    expect(edit.actions?.find((action) => action.id === 'open-written-revision')).toEqual({
      id: 'open-written-revision', label: 'Open presentation at v1', selection: { kind: 'node', id: 'deck', revisionId: 'v1' },
    });
    // A revision the viewer cannot see in the deck's list is not offered.
    const unseen = runPane({ ...running, status: 'completed' }, {
      authorized: { nodeId: 'run', workItem: { nodeId: 'deck', label: 'Sprint review', meta: 'v9' } },
    });
    expect(unseen.actions?.map((action) => action.id)).not.toContain('open-written-revision');
  });
});

describe('a transcript names when the call ran, not when it became ready', () => {
  // As projected live: the transcript node's time is its transcript-ready event
  // (09:02 local), after a call that ran 08:30–09:00 with lines at 08:42–08:53.
  const ready = { ...transcript, startedAt: '2026-09-21T13:02:00.000Z', endedAt: undefined };
  const segments = [
    { id: 's1', at: '2026-09-21T12:42:00.000Z', speaker: 'Connor', text: 'Release risks before noon.' },
    { id: 's3', at: '2026-09-21T12:53:00.000Z', speaker: 'Connor', text: 'Then the deck needs an owner.' },
    { id: 's2', at: '2026-09-21T12:47:00.000Z', speaker: 'Frank', text: 'Agreed.' },
  ];
  const base = { node: ready, nodesById: new Map([...nodesById, ['transcript', ready]]), edges, timezone: ZONE };

  it('takes the meeting span the server put in its lines', () => {
    const detail = workActivityPaneDetail({
      ...base,
      authorized: {
        nodeId: 'transcript',
        lines: ['Planning sync · 08:30–09:00', '2 speakers · 1 action item'],
        transcript: { segments, askEnabled: false },
      },
    });
    expect(detail.banner?.description).toBe('Planning sync transcript · 08:30–09:00');
    expect(detail.banner?.description).not.toContain('09:02');
  });

  it('falls back to when its lines were spoken when no meeting was disclosed', () => {
    const detail = workActivityPaneDetail({
      ...base,
      authorized: { nodeId: 'transcript', lines: ['2 speakers · 1 action item'], transcript: { segments, askEnabled: false } },
    });
    expect(detail.banner?.description).toBe('Planning sync transcript · 08:42–08:53');
  });

  it('says the same in a reference row on the run it fed', () => {
    const detail = workActivityPaneDetail({
      node: agent,
      nodesById: base.nodesById,
      edges,
      timezone: ZONE,
      detailOf: (id) => (id === 'transcript'
        ? { nodeId: 'transcript', lines: ['Planning sync · 08:30–09:00'], transcript: { segments, askEnabled: false } }
        : undefined),
    });
    const row = detail.sections?.sources?.find((source) => source.id === 'transcript');
    expect(row?.meta).toContain('08:30–09:00');
    expect(row?.meta).not.toContain('from 09:02');
  });
});

describe('the pane a meeting and a terminal open', () => {
  it('says the transcript is ready, with the range and the speaker count', () => {
    const detail = workActivityPaneDetail({
      node: meeting,
      nodesById,
      edges,
      timezone: ZONE,
      ownedByViewer: false,
      authorized: {
        nodeId: 'meeting',
        lines: ['08:30–09:00 · 30 min'],
        participants: [{ id: 'a', label: 'Connor' }, { id: 'b', label: 'Frank' }],
      },
    });
    expect(detail.subtitle).toBe('Meeting transcript · Shared with you');
    expect(detail.banner).toEqual({
      tone: 'success',
      title: 'Transcript ready',
      description: 'Planning sync · 08:30–09:00 · 2 speakers',
    });
  });

  it('names the terminal’s own state, and warns about observation only when it must', () => {
    const observing = { ...terminal, capabilities: ['observe-terminal' as const] };
    const authorized = { nodeId: 'terminal', badge: 'Tests running', lines: ['Gateway / WORK-144'] };
    const detail = workActivityPaneDetail({ node: observing, nodesById, edges, timezone: ZONE, authorized, ownedByViewer: false });
    expect(detail.banner).toEqual({
      tone: 'info',
      title: 'Tests running in cloud terminal',
      description: 'Session started 09:15 · Shared with you',
    });
    // The owner's own terminal was not shared with them.
    expect(workActivityPaneDetail({ node: observing, nodesById, edges, timezone: ZONE, authorized, ownedByViewer: true }).banner)
      .toMatchObject({ description: 'Session started 09:15' });
    // Telling someone who CAN look that looking needs a capability is noise.
    expect(detail.note).toBeUndefined();

    const blind = workActivityPaneDetail({ node: { ...terminal, capabilities: [] }, nodesById, edges, timezone: ZONE, authorized });
    expect(blind.note).toContain('does not hold');
  });
});

describe('reaching the recording a transcript came from', () => {
  const transcriptNode = { ...transcript, capabilities: ['view-transcript' as const] };
  const byId = new Map([...nodesById, [transcriptNode.id, transcriptNode]]);

  it('offers Open in Recordings on the meeting pane, aimed at the transcript node', () => {
    const onOpenNode = vi.fn();
    const detail = workActivityPaneDetail({
      node: meeting,
      nodesById: byId,
      edges,
      timezone: ZONE,
      detailOf: (id) => (id === 'transcript' ? { nodeId: 'transcript', transcript: { segments: [], askEnabled: true } } : undefined),
      onOpenNode,
    });
    const action = detail.actions?.find((candidate) => candidate.id === 'open-recording');
    expect(action?.label).toBe('Open in Recordings');
    action?.onSelect?.();
    // Aimed at the node that HOLDS the transcript, so the server answers with
    // the recording route rather than the host guessing one.
    expect(onOpenNode).toHaveBeenCalledWith('transcript');
  });

  it('offers it on the transcript’s own pane too', () => {
    const detail = workActivityPaneDetail({
      node: transcriptNode,
      nodesById: byId,
      edges,
      timezone: ZONE,
      authorized: { nodeId: 'transcript', transcript: { segments: [], askEnabled: true } },
      onOpenNode: vi.fn(),
    });
    expect(detail.actions?.map((a) => a.id)).toContain('open-recording');
  });

  it('withholds it from a viewer who may not open the transcript', () => {
    const detail = workActivityPaneDetail({
      node: { ...transcript, capabilities: [] },
      nodesById,
      edges,
      timezone: ZONE,
      authorized: { nodeId: 'transcript', transcript: { segments: [], askEnabled: true } },
      onOpenNode: vi.fn(),
    });
    expect(detail.actions?.map((a) => a.id) ?? []).not.toContain('open-recording');
  });
});

describe('a plain document and a work item pane', () => {
  const plainDoc = node({ id: 'docs', kind: 'document', title: 'Project documents', capabilities: ['view-document'] });
  const byId = new Map([...nodesById, [plainDoc.id, plainDoc]]);

  it('banners the line its card shows instead of a placeholder', () => {
    // Live: the card read "Release plan · rev 6 · 09:08" and the pane said
    // only "Project documents / Shared work context".
    const detail = workActivityPaneDetail({
      node: plainDoc, nodesById: byId, edges, timezone: ZONE,
      authorized: { nodeId: 'docs', lines: ['Release plan · rev 6 · 09:08'] },
    });
    expect(detail.banner).toEqual({ tone: 'info', title: 'Project documents', description: 'Release plan · rev 6 · 09:08' });
    // With nothing authorized to say, the honest placeholder stays.
    expect(pane(plainDoc).banner?.description).toBe('Shared work context');
  });

  it('names the time its card shows when nothing else is authorized', () => {
    // Live: #general's card read "from 22:19" and its pane "Shared work context".
    const general = node({ id: 'general', kind: 'conversation', title: '#general', startedAt: '2026-09-21T02:19:00.000Z' });
    const detail = pane(general);
    expect(detail.banner?.description).toMatch(/^Shared with you · from \d{2}:19$/);
  });

  it('does not repeat a work item description the pane already prints', () => {
    const detail = pane(workItem);
    expect(detail.sections?.description).toBe('Gateway · Coverage checks');
    expect(detail.banner).toEqual({ tone: 'info', title: 'WORK-144' });
  });

  it('offers Open document through the authorized exchange, only with the capability', () => {
    const onOpenNode = vi.fn();
    const detail = workActivityPaneDetail({ node: plainDoc, nodesById: byId, edges, timezone: ZONE, onOpenNode });
    const action = detail.actions?.find((candidate) => candidate.id === 'open-document');
    expect(action?.label).toBe('Open document');
    action?.onSelect?.();
    expect(onOpenNode).toHaveBeenCalledWith('docs');

    const without = workActivityPaneDetail({ node: { ...plainDoc, capabilities: [] }, nodesById: byId, edges, timezone: ZONE, onOpenNode });
    expect(without.actions?.map((a) => a.id) ?? []).not.toContain('open-document');
    // A presentation opens from its artifact inspector, not from here.
    const deckPane = workActivityPaneDetail({
      node: { ...plainDoc, id: 'deck2' }, nodesById: byId, edges, timezone: ZONE, onOpenNode,
      artifact: { revisions: [], mediaKind: 'presentation' },
    });
    expect(deckPane.actions?.map((a) => a.id) ?? []).not.toContain('open-document');
  });
});

describe('a stopped step and a conversation pane', () => {
  // The live loop: "Read the conversation" failed, and the three steps after
  // it are `stopped`. Their panes opened on "Shared work context".
  const failedStep = node({ id: 'read-chat', kind: 'run', title: 'Read the conversation', status: 'error', capabilities: ['view-run'] });
  const readDocs = node({ id: 'read-docs', kind: 'run', title: 'Read the source documents', status: 'stopped', capabilities: ['view-run'] });
  const render = node({ id: 'render', kind: 'run', title: 'Render the deck (.pptx)', status: 'stopped', capabilities: ['view-run'] });
  const general = node({ id: 'general', kind: 'conversation', title: '#general', status: 'completed', capabilities: ['message', 'join-conversation'] });
  const byId = new Map([failedStep, readDocs, render, general].map((item) => [item.id, item]));
  const details: Record<string, { nodeId: string; inputs: Array<{ nodeId: string; label: string }> }> = {
    'read-docs': { nodeId: 'read-docs', inputs: [{ nodeId: 'read-chat', label: 'Read the conversation' }] },
    render: { nodeId: 'render', inputs: [{ nodeId: 'read-docs', label: 'Read the source documents' }] },
  };
  const stepPane = (target: ViewerWorkNode, onOpenNode = vi.fn()) => workActivityPaneDetail({
    node: target, nodesById: byId, edges: [], timezone: ZONE, ownedByViewer: false,
    authorized: details[target.id], detailOf: (id) => details[id], onOpenNode,
  });

  it('says stopped, and names the failed step it was waiting on — through other stopped steps', () => {
    expect(stepPane(readDocs).banner).toEqual({
      tone: 'info', title: 'Read the source documents stopped', description: 'Not run — Read the conversation failed first',
    });
    expect(stepPane(render).banner?.description).toBe('Not run — Read the conversation failed first');
    expect(stepPane(render).subtitle).toBe('Run · Stopped');
  });

  it('names the failed step, not the loop run that failed because of it', () => {
    // Live: every step also lists the loop's own run as an input, and that run
    // is `error` too. "Presentation from documents failed first" was the pane
    // blaming the run for its own step's failure.
    const loopRun = node({ id: 'loop', kind: 'run', title: 'Presentation from documents', status: 'error' });
    const draft = node({ id: 'draft', kind: 'run', title: 'Draft the slides', status: 'stopped' });
    const graph = new Map([loopRun, failedStep, readDocs, draft].map((item) => [item.id, item]));
    const withRun: Record<string, { nodeId: string; inputs: Array<{ nodeId: string; label: string }> }> = {
      'read-chat': { nodeId: 'read-chat', inputs: [{ nodeId: 'loop', label: 'Presentation from documents' }] },
      'read-docs': { nodeId: 'read-docs', inputs: [{ nodeId: 'read-chat', label: 'Read the conversation' }, { nodeId: 'loop', label: 'Presentation from documents' }] },
      draft: { nodeId: 'draft', inputs: [{ nodeId: 'loop', label: 'Presentation from documents' }, { nodeId: 'read-docs', label: 'Read the source documents' }] },
    };
    const detail = workActivityPaneDetail({
      node: draft, nodesById: graph, edges: [], timezone: ZONE, authorized: withRun.draft, detailOf: (id) => withRun[id],
    });
    expect(detail.banner?.description).toBe('Not run — Read the conversation failed first');
  });

  it('offers Open run on a stopped step the viewer may open', () => {
    const onOpenNode = vi.fn();
    const action = stepPane(render, onOpenNode).actions?.find((candidate) => candidate.id === 'inspect-run');
    action?.onSelect?.();
    expect(onOpenNode).toHaveBeenCalledWith('render');
    expect(stepPane({ ...render, capabilities: [] }).actions?.map((a) => a.id) ?? []).not.toContain('inspect-run');
  });

  it('falls back to a plain stopped line when nothing upstream failed', () => {
    const lone = { ...readDocs, id: 'lone' };
    const detail = workActivityPaneDetail({ node: lone, nodesById: new Map([[lone.id, lone]]), edges: [], timezone: ZONE });
    expect(detail.banner?.description).toBe('Stopped before it finished');
  });

  it('offers Open conversation only with join-conversation', () => {
    const onOpenNode = vi.fn();
    const action = stepPane(general, onOpenNode).actions?.find((candidate) => candidate.id === 'open-conversation');
    expect(action?.label).toBe('Open conversation');
    action?.onSelect?.();
    expect(onOpenNode).toHaveBeenCalledWith('general');
    expect(stepPane({ ...general, capabilities: ['message'] }).actions?.map((a) => a.id) ?? []).not.toContain('open-conversation');
  });
});

describe('the question a transcript Ask starts from', () => {
  it('is made of the transcript’s own speakers and opening line', () => {
    expect(draftTranscriptQuestion({
      segments: [
        { speaker: 'Connor', text: 'Release risks before noon.' },
        { speaker: 'Frank', text: 'Agreed. I will take the rollback owner for the gateway change.' },
        { speaker: 'Connor', text: 'Then the deck needs an owner and a mitigation per risk.' },
      ],
    })).toBe('What did Connor and Frank decide about release risks before noon?');
  });

  it('names one speaker as one speaker', () => {
    expect(draftTranscriptQuestion({ segments: [{ speaker: 'Connor', text: 'Ship it.' }] }))
      .toBe('What did Connor decide about ship it?');
  });

  it('invents nothing when there is nothing to go on', () => {
    expect(draftTranscriptQuestion(undefined)).toBe('What was decided here?');
    expect(draftTranscriptQuestion({ segments: [] })).toBe('What was decided here?');
    expect(draftTranscriptQuestion({ segments: [{ speaker: '', text: 'Release risks.' }] }))
      .toBe('What was decided about release risks?');
  });
});

describe('the sharing clause', () => {
  it('says "Yours" on your own graph rather than claiming somebody shared it with you', () => {
    expect(sharingClause(deck, true)).toBe('Yours');
    expect(pane(deck, { ownedByViewer: true }).subtitle).toBe('Document · Yours');
  });

  it('says nothing when the host did not say whose graph this is', () => {
    expect(sharingClause(deck, undefined)).toBeUndefined();
    expect(workActivityPaneDetail({ node: deck, nodesById, edges, timezone: ZONE }).subtitle).toBe('Document');
  });

  it('says nothing for a row the reader was only told exists', () => {
    const hidden = { ...deck, disclosure: 'existence' as const };
    expect(sharingClause(hidden, false)).toBeUndefined();
  });

  it('carries the same clause onto a terminal footer instead of a fixed "Shared"', () => {
    expect(pane(terminal, { ownedByViewer: true }).footer)
      .toEqual({ label: 'Cloud session · 09:15', note: 'Yours' });
    expect(workActivityPaneDetail({ node: terminal, nodesById, edges, timezone: ZONE }).footer)
      .toEqual({ label: 'Cloud session · 09:15' });
  });
});
