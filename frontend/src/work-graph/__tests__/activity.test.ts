import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WORK_ACTIVITY_WINDOW_MS,
  buildWorkActivityPresentation,
  defaultWorkActivityWindow,
  followingWorkActivityWindow,
  revisionSelectionOf,
  workActivityData,
  workActivityDayBounds,
  workGraphQueryWindow,
} from '../activity';
import type { WorkActivityV2Input } from '../activity';
import type { ViewerWorkEdge, ViewerWorkNode } from '../contracts';

const NOW = Date.parse('2026-09-21T14:45:00.000Z');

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

/** One project anchor, one meeting anchor, and a document shared between them. */
const v1Nodes: ViewerWorkNode[] = [
  node({ id: 'project-1', kind: 'project', title: 'Sprint review', status: 'running' }),
  node({ id: 'agent-1', kind: 'agent', title: 'Presentation agent', status: 'running' }),
  node({ id: 'deck-1', kind: 'document', title: 'Release readiness', endedAt: '2026-09-21T14:20:00.000Z' }),
  node({ id: 'meeting-1', kind: 'meeting', title: 'Planning sync', endedAt: '2026-09-21T13:00:00.000Z' }),
  node({ id: 'transcript-1', kind: 'transcript', title: 'Planning transcript' }),
  node({ id: 'orphan-1', kind: 'change', title: 'Unattached change' }),
];
const v1Edges: ViewerWorkEdge[] = [
  edge({ id: 'e-project-agent', fromId: 'project-1', toId: 'agent-1' }),
  edge({ id: 'e-agent-deck', fromId: 'agent-1', toId: 'deck-1' }),
  edge({ id: 'e-meeting-transcript', fromId: 'meeting-1', toId: 'transcript-1' }),
  edge({ id: 'e-transcript-agent', fromId: 'transcript-1', toId: 'agent-1' }),
];

function presentationInput(overrides: Partial<Parameters<typeof buildWorkActivityPresentation>[0]> = {}) {
  return {
    nodes: v1Nodes,
    edges: v1Edges,
    now: NOW,
    day: '2026-09-21',
    timezone: 'UTC',
    mode: 'split' as const,
    onWindowChange: vi.fn(),
    onViewChange: vi.fn(),
    ...overrides,
  };
}

describe('v1 fallback efforts come only from real provenance anchors', () => {
  it('builds one effort per anchor from the nodes and edges reachable from it', () => {
    const data = workActivityData({ nodes: v1Nodes, edges: v1Edges, now: NOW });
    expect(data.efforts.map((effort) => effort.id)).toEqual(['project-1', 'meeting-1']);

    const [project, meeting] = data.efforts;
    expect(project.title).toBe('Sprint review');
    // Owned members are disjoint: the transcript is one hop from the meeting
    // and two from the project, so the meeting owns it.
    expect([...project.nodeIds].sort()).toEqual(['agent-1', 'deck-1', 'project-1', 'transcript-1']);
    expect(project.contextNodeIds).toEqual(['transcript-1']);
    expect([...project.edgeIds].sort()).toEqual(['e-agent-deck', 'e-project-agent', 'e-transcript-agent']);
    // The shared input appears in both frames under one canonical id, and the
    // meeting's effort does not swallow the coding session behind it.
    expect([...meeting.nodeIds].sort()).toEqual(['agent-1', 'meeting-1', 'transcript-1']);
    expect(meeting.contextNodeIds).toEqual(['agent-1']);
    expect([...meeting.edgeIds].sort()).toEqual(['e-meeting-transcript', 'e-transcript-agent']);
    // An unattached node belongs to no anchor and is never grouped into one.
    expect(data.efforts.some((effort) => effort.nodeIds.includes('orphan-1'))).toBe(false);
  });

  it('never merges two anchors into one effort through a connecting edge', () => {
    const nodes = [
      node({ id: 'project-a', kind: 'project', title: 'Gateway' }),
      node({ id: 'project-b', kind: 'project', title: 'Coverage checks' }),
      node({ id: 'run-a', kind: 'run', title: 'Nightly run' }),
    ];
    const edges = [
      edge({ id: 'e-a-b', fromId: 'project-a', toId: 'project-b' }),
      edge({ id: 'e-b-run', fromId: 'project-b', toId: 'run-a' }),
    ];
    const data = workActivityData({ nodes, edges, now: NOW });
    expect(data.efforts.find((e) => e.id === 'project-a')?.nodeIds).not.toContain('run-a');
    expect([...(data.efforts.find((e) => e.id === 'project-b')?.nodeIds ?? [])].sort())
      .toEqual(['project-a', 'project-b', 'run-a']);
  });

  it('produces no efforts without an anchor, so the host keeps the legacy renderer', () => {
    const nodes = [
      node({ id: 'doc-1', kind: 'document', title: 'Loose page' }),
      node({ id: 'agent-2', kind: 'agent', title: 'Agent' }),
    ];
    const edges = [edge({ id: 'e-1', fromId: 'agent-2', toId: 'doc-1' })];
    expect(workActivityData({ nodes, edges, now: NOW }).efforts).toEqual([]);
    expect(buildWorkActivityPresentation(presentationInput({ nodes, edges }))).toBeNull();
  });

  it('refuses to title an effort with an existence-only or locked placeholder', () => {
    const nodes = [
      node({ id: 'hidden', kind: 'project', title: 'Project', disclosure: 'existence' }),
      node({ id: 'locked', kind: 'task', title: 'WORK-144', locked: true }),
    ];
    expect(workActivityData({ nodes, edges: [], now: NOW }).efforts).toEqual([]);
  });

  it('never animates an edge and never claims replay on the v1 path', () => {
    const data = workActivityData({ nodes: v1Nodes, edges: v1Edges, now: NOW });
    expect(data.activeEdgeIds).toEqual([]);
    expect(data.temporalMode).toBe('recent');
    // No artifact, tools, feedback or freshness is invented for v1 members.
    expect(data.details['agent-1']).toMatchObject({ emphasis: 'current' });
    expect(data.details['deck-1']).toMatchObject({ emphasis: 'earlier' });
    expect(data.details['transcript-1']).toMatchObject({ emphasis: 'input' });
    for (const detail of Object.values(data.details)) {
      expect(detail.artifact).toBeUndefined();
      expect(detail.tools).toBeUndefined();
      expect(detail.feedbackCount).toBeUndefined();
      expect(detail.fresh).toBeUndefined();
    }
    expect(data.details['orphan-1']).toBeUndefined();
  });

  it('buckets real observed instants of effort members into time-strip events', () => {
    const data = workActivityData({ nodes: v1Nodes, edges: v1Edges, now: NOW });
    const at = (iso: string) => Math.floor(Date.parse(iso) / 60_000) * 60_000;
    expect(data.events.find((event) => event.at === at('2026-09-21T14:40:00.000Z'))?.count).toBe(4);
    expect(data.events.map((event) => event.at)).toEqual([...data.events.map((e) => e.at)].sort((a, b) => a - b));
  });
});

describe('v2 snapshots are copied, not inferred', () => {
  const nodes: ViewerWorkNode[] = [
    node({ id: 'deck', kind: 'document', title: 'Sprint review', status: 'running' }),
    node({ id: 'agent', kind: 'agent', title: 'Presentation agent', status: 'running' }),
    node({ id: 'gone', kind: 'run', title: 'Filtered run' }),
  ];
  const edges: ViewerWorkEdge[] = [
    edge({ id: 'e-generate', fromId: 'agent', toId: 'deck' }),
    edge({ id: 'e-stale', fromId: 'agent', toId: 'deck' }),
  ];
  const v2: WorkActivityV2Input = {
    efforts: [{
      id: 'effort-1',
      anchorNodeId: 'deck',
      title: 'Sprint review',
      nodeIds: ['deck', 'agent', 'not-authorized'],
      edgeIds: ['e-generate', 'not-authorized-edge'],
      contextNodeIds: ['gone'],
    }],
    details: [{
      nodeId: 'deck',
      freshness: { observedAt: '2026-09-21T14:44:00.000Z', expiresAt: '2026-09-21T14:46:00.000Z' },
      tools: ['Slides', 'Charts'],
      attention: {
        kind: 'reviewing',
        observedAt: '2026-09-21T14:44:00.000Z',
        expiresAt: '2026-09-21T14:50:00.000Z',
        revisionId: 'v2',
      },
      feedback: { count: 2, through: '2026-09-21T14:44:00.000Z' },
      artifact: {
        mediaKind: 'presentation',
        revisions: [
          { id: 'v1', label: 'v1', createdAt: '2026-09-21T13:00:00.000Z' },
          {
            id: 'v2',
            label: 'v2',
            createdAt: '2026-09-21T14:00:00.000Z',
            anchors: [{ kind: 'slide', id: 'slide-4', label: 'Slide 4' }],
          },
        ],
        pending: {
          revisionId: 'v3',
          attemptId: 'attempt-1',
          label: 'v3',
          status: 'generating',
          startedAt: '2026-09-21T14:40:00.000Z',
          updatedAt: '2026-09-21T14:44:00.000Z',
        },
      },
    }],
    operations: [
      { edgeId: 'e-generate', processNodeId: 'agent', attemptId: 'attempt-1', observedAt: '2026-09-21T14:44:00.000Z', expiresAt: '2026-09-21T14:46:00.000Z' },
      { edgeId: 'e-stale', processNodeId: 'agent', attemptId: 'attempt-0', observedAt: '2026-09-21T14:00:00.000Z', expiresAt: '2026-09-21T14:05:00.000Z' },
    ],
    eventBuckets: [{ at: '2026-09-21T14:40:00.000Z', count: 3 }, { at: 'not-a-time', count: 9 }],
    temporal: {
      mode: 'live',
      observedAt: '2026-09-21T14:45:00.000Z',
      coverage: { from: '2026-09-21T00:00:00.000Z', through: '2026-09-21T14:45:00.000Z', complete: true },
    },
  };

  it('keeps explicit membership and drops ids the snapshot did not authorize', () => {
    const data = workActivityData({ nodes, edges, v2, now: NOW });
    expect(data.efforts).toEqual([{
      id: 'effort-1',
      title: 'Sprint review',
      nodeIds: ['deck', 'agent'],
      edgeIds: ['e-generate'],
      // The server's own folded context, unioned with where the chain starts:
      // nothing in the effort points at the agent.
      contextNodeIds: ['gone', 'agent'],
      // Read off the artifact state of a member, not composed from nothing.
      subtitle: 'v3 generating · v2 available',
    }]);
  });

  it('animates only an operation whose lease has not expired', () => {
    expect(workActivityData({ nodes, edges, v2, now: NOW }).activeEdgeIds).toEqual(['e-generate']);
    const later = workActivityData({ nodes, edges, v2, now: Date.parse('2026-09-21T14:47:00.000Z') });
    expect(later.activeEdgeIds).toEqual([]);
  });

  it('carries revisions, anchors, tools, attention and feedback through unchanged', () => {
    const detail = workActivityData({ nodes, edges, v2, now: NOW }).details.deck;
    expect(detail.fresh).toBe(true);
    expect(detail.tools).toEqual(['Slides', 'Charts']);
    expect(detail.attentionLabel).toBe('Reviewing v2');
    expect(detail.feedbackCount).toBe(2);
    expect(detail.artifact?.revisions).toEqual([
      { id: 'v1', label: 'v1', createdAt: '2026-09-21T13:00:00.000Z' },
      {
        id: 'v2',
        label: 'v2',
        createdAt: '2026-09-21T14:00:00.000Z',
        anchorId: 'slide-4',
        anchorLabel: 'Slide 4',
        slides: [{ id: 'slide-4', index: 1, title: 'Slide 4' }],
      },
    ]);
    expect(detail.artifact?.pending).toEqual({ id: 'v3', label: 'v3', status: 'generating' });
  });

  it('drops freshness and attention once their leases expire', () => {
    const detail = workActivityData({ nodes, edges, v2, now: Date.parse('2026-09-21T15:00:00.000Z') }).details.deck;
    expect(detail.fresh).toBeUndefined();
    expect(detail.attentionLabel).toBeUndefined();
  });

  it('keeps a failed pending attempt out of the selectable revisions', () => {
    const failed: WorkActivityV2Input = {
      ...v2,
      details: [{
        nodeId: 'deck',
        artifact: {
          mediaKind: 'presentation',
          revisions: v2.details![0].artifact!.revisions,
          pending: { ...v2.details![0].artifact!.pending!, status: 'failed' },
        },
      }],
    };
    const detail = workActivityData({ nodes, edges, v2: failed, now: NOW }).details.deck;
    expect(detail.artifact?.pending).toEqual({ id: 'v3', label: 'v3', status: 'failed' });
    expect(detail.artifact?.revisions.map((revision) => revision.id)).toEqual(['v1', 'v2']);
    expect(detail.artifact?.revisions.some((revision) => revision.id === 'v3')).toBe(false);
  });

  it('calls a live latest-state result recent, and only an as-of result as-of', () => {
    expect(workActivityData({ nodes, edges, v2, now: NOW }).temporalMode).toBe('recent');
    expect(workActivityData({
      nodes,
      edges,
      v2: { ...v2, temporal: { ...v2.temporal!, mode: 'recent' } },
      now: NOW,
    }).temporalMode).toBe('recent');
    expect(workActivityData({
      nodes,
      edges,
      v2: { ...v2, temporal: { ...v2.temporal!, mode: 'as-of' } },
      now: NOW,
    }).temporalMode).toBe('as-of');
  });

  it('gives a node outside every effort its pane chrome — #general keeps "Open conversation" (Loop 37 activity)', () => {
    const general = node({ id: 'general', kind: 'conversation', title: '#general', capabilities: ['message', 'join-conversation'] });
    const onOpenNode = vi.fn();
    const data = workActivityData({ nodes: [...nodes, general], edges, v2, now: NOW, onOpenNode });
    const action = data.details.general?.actions?.find((candidate) => candidate.id === 'open-conversation');
    expect(action?.label).toBe('Open conversation');
  });

  it('uses the snapshot event buckets and ignores malformed ones', () => {
    expect(workActivityData({ nodes, edges, v2, now: NOW }).events)
      .toEqual([{ at: Date.parse('2026-09-21T14:40:00.000Z'), count: 3 }]);
  });
});

describe('window and day bounds', () => {
  it('uses real IANA bounds, including a 23-hour and a 25-hour day', () => {
    const spring = workActivityDayBounds('2026-03-08', 'America/New_York');
    expect(spring.end - spring.start).toBe(23 * 60 * 60_000);
    const fall = workActivityDayBounds('2026-11-01', 'America/New_York');
    expect(fall.end - fall.start).toBe(25 * 60 * 60_000);
    const utc = workActivityDayBounds('2026-09-21', 'UTC');
    expect(utc.start).toBe(Date.parse('2026-09-21T00:00:00.000Z'));
    expect(utc.end).toBe(Date.parse('2026-09-22T00:00:00.000Z'));
  });

  it('defaults to the latest fifteen minutes, following now', () => {
    const bounds = workActivityDayBounds('2026-09-21', 'UTC');
    expect(defaultWorkActivityWindow(bounds, NOW)).toEqual({
      start: NOW - DEFAULT_WORK_ACTIVITY_WINDOW_MS,
      end: NOW,
      following: true,
    });
  });

  it('clamps the default to the start of a day that has only just begun', () => {
    const bounds = workActivityDayBounds('2026-03-08', 'America/New_York');
    const justAfterMidnight = bounds.start + 60_000;
    expect(defaultWorkActivityWindow(bounds, justAfterMidnight)).toEqual({
      start: bounds.start,
      end: justAfterMidnight,
      following: true,
    });
  });

  it('stops following on a day that is already over', () => {
    const bounds = workActivityDayBounds('2026-09-20', 'UTC');
    const window = defaultWorkActivityWindow(bounds, NOW);
    expect(window.following).toBe(false);
    expect(window.end).toBe(bounds.end);
  });

  it('advances a following window without changing its length or leaving the day', () => {
    const bounds = workActivityDayBounds('2026-09-21', 'UTC');
    const window = defaultWorkActivityWindow(bounds, NOW);
    const later = followingWorkActivityWindow(window, bounds, NOW + 60_000);
    expect(later.end).toBe(NOW + 60_000);
    expect(later.end - later.start).toBe(DEFAULT_WORK_ACTIVITY_WINDOW_MS);
    // Past the end of the day it pins to the boundary rather than running on.
    expect(followingWorkActivityWindow(window, bounds, bounds.end + 3_600_000).end).toBe(bounds.end);
    // A paused window and a window with nowhere to go keep their identity.
    const paused = { ...window, following: false };
    expect(followingWorkActivityWindow(paused, bounds, NOW + 60_000)).toBe(paused);
    expect(followingWorkActivityWindow(window, bounds, NOW)).toBe(window);
  });
});

describe('presentation assembly', () => {
  it('assembles a controlled presentation with the host window, view and callbacks', () => {
    const onWindowChange = vi.fn();
    const onViewChange = vi.fn();
    const onFeedback = vi.fn();
    // Wide enough to keep every fixture member visible; narrowing is the
    // client-side filter's job and is covered on its own below.
    const window = { start: 0, end: NOW + 60_000, following: false };
    const view = { focusedEffortId: 'project-1', expandedSourceEfforts: ['meeting-1'], canvasInitialized: true };
    const presentation = buildWorkActivityPresentation(presentationInput({
      window, view, onWindowChange, onViewChange, onFeedback, mode: 'full',
    }))!;

    expect(presentation.mode).toBe('full');
    expect(presentation.window).toEqual(window);
    expect(presentation.view).toBe(view);
    expect(presentation.bounds).toEqual(workActivityDayBounds('2026-09-21', 'UTC'));
    expect(presentation.onWindowChange).toBe(onWindowChange);
    expect(presentation.onViewChange).toBe(onViewChange);
    expect(presentation.onFeedback).toBe(onFeedback);
    expect(presentation.efforts).toHaveLength(2);
  });

  it('falls back to a closed inspector and a default window when the host has stored none', () => {
    const presentation = buildWorkActivityPresentation(presentationInput())!;
    expect(presentation.view).toEqual({ focusedEffortId: null, expandedSourceEfforts: [] });
    expect(presentation.window).toEqual({
      start: NOW - DEFAULT_WORK_ACTIVITY_WINDOW_MS,
      end: NOW,
      following: true,
    });
  });
});

describe('the interval the server is asked for', () => {
  const bounds = workActivityDayBounds('2026-09-21', 'America/New_York');
  const wholeDay = {
    start: new Date(bounds.start).toISOString(),
    end: new Date(bounds.end).toISOString(),
    mode: 'live' as const,
  };

  it('is the whole local day, live, whatever the viewer is looking at', () => {
    // Changing this restarts the subscription, and the panel says "Loading
    // shared work…" while it does. Every visible window has to map to the SAME
    // query, or dragging a time handle reloads the graph under the reader.
    expect(workGraphQueryWindow(bounds)).toEqual(wholeDay);
    expect(workGraphQueryWindow(bounds)).toEqual(workGraphQueryWindow(bounds));
  });

  it('changes only when the DAY does', () => {
    const yesterday = workActivityDayBounds('2026-09-20', 'America/New_York');
    expect(workGraphQueryWindow(yesterday)).not.toEqual(wholeDay);
  });
});

describe('reading the graph the way the work ran', () => {
  const graph = {
    nodes: [
      node({ id: 'meeting', kind: 'meeting', title: 'Planning sync' }),
      node({ id: 'transcript', kind: 'transcript', title: 'Transcript' }),
      node({ id: 'run', kind: 'run', title: 'Generate presentation', status: 'running' }),
      node({ id: 'plan', kind: 'document', title: 'Release plan' }),
      node({ id: 'deck', kind: 'document', title: 'Sprint review' }),
      node({ id: 'change-1', kind: 'change', title: 'Document change' }),
      node({ id: 'change-2', kind: 'change', title: 'Sprint review · revision' }),
      node({ id: 'change-3', kind: 'change', title: 'Document change' }),
    ],
    edges: [
      // Sources declare provenance backwards: consumer derived-from source.
      edge({ id: 'e-run-plan', fromId: 'run', toId: 'plan', relation: 'derived-from' }),
      edge({ id: 'e-transcript-meeting', fromId: 'transcript', toId: 'meeting', relation: 'derived-from' }),
      edge({ id: 'e-run-transcript', fromId: 'run', toId: 'transcript', relation: 'derived-from' }),
      edge({ id: 'e-run-deck', fromId: 'run', toId: 'deck', relation: 'produced' }),
      edge({ id: 'e-change1-deck', fromId: 'change-1', toId: 'deck', relation: 'edited' }),
      edge({ id: 'e-change2-deck', fromId: 'change-2', toId: 'deck', relation: 'edited' }),
      edge({ id: 'e-change3-plan', fromId: 'change-3', toId: 'plan', relation: 'edited' }),
    ],
  };
  const v2: WorkActivityV2Input = {
    efforts: [{
      id: 'effort',
      anchorNodeId: 'meeting',
      title: 'Sprint review',
      nodeIds: ['meeting', 'transcript', 'run', 'plan', 'deck', 'change-1', 'change-2', 'change-3'],
      edgeIds: graph.edges.map((e) => e.id),
      contextNodeIds: [],
    }],
    details: [
      { nodeId: 'deck', artifact: { mediaKind: 'presentation', revisions: [{ id: 'v1', label: 'v1', createdAt: '2026-09-21T13:00:00.000Z' }] } },
      { nodeId: 'plan', artifact: { mediaKind: 'document', revisions: [{ id: 'v6', label: 'v6', createdAt: '2026-09-21T13:08:00.000Z' }] } },
    ],
  };

  it('folds a revision node into the artifact whose detail already lists it', () => {
    const data = workActivityData({ ...graph, v2, now: NOW, timezone: 'UTC' });
    const [effort] = data.efforts;
    expect(effort.nodeIds).toEqual(['meeting', 'transcript', 'run', 'plan', 'deck']);
    // The edges that only existed to attach them go too.
    expect(effort.edgeIds).toEqual(['e-run-plan', 'e-transcript-meeting', 'e-run-transcript', 'e-run-deck']);
    // Nothing is lost: the revisions are in the artifact's own detail.
    expect(data.details.deck.artifact?.revisions.map((r) => r.id)).toEqual(['v1']);
  });

  it('keeps a change node that does anything else in the effort', () => {
    const busy = {
      ...graph,
      edges: [...graph.edges, edge({ id: 'e-run-change1', fromId: 'run', toId: 'change-1', relation: 'produced' })],
    };
    const data = workActivityData({
      ...busy,
      v2: { ...v2, efforts: [{ ...v2.efforts[0], edgeIds: busy.edges.map((e) => e.id) }] },
      now: NOW,
      timezone: 'UTC',
    });
    expect(data.efforts[0].nodeIds).toContain('change-1');
    expect(data.efforts[0].nodeIds).not.toContain('change-2');
  });

  it('turns every derived-from arrow around so the flow reads source to consumer', () => {
    const data = workActivityData({ ...graph, v2, now: NOW, timezone: 'UTC' });
    expect(data.reversedEdgeIds).toEqual(['e-run-plan', 'e-transcript-meeting', 'e-run-transcript']);
    // `produced` already points the way the work went.
    expect(data.reversedEdgeIds).not.toContain('e-run-deck');
  });

  it('reverses derived-from on the v1 path too, and only for effort members', () => {
    const data = workActivityData({ ...graph, now: NOW, timezone: 'UTC' });
    expect(data.reversedEdgeIds).toContain('e-transcript-meeting');
    expect(data.reversedEdgeIds).not.toContain('e-run-deck');
  });
});

const graphFixture = {
  nodes: [
    // The meeting has happened (its transcript exists), so it carries a
    // `startedAt`; only a scheduled room that has not started earns the
    // client-derived "Scheduled" badge in panes.ts.
    node({ id: 'meeting', kind: 'meeting', title: 'Planning sync', startedAt: '2026-09-21T12:30:00.000Z' }),
    node({ id: 'transcript', kind: 'transcript', title: 'Transcript' }),
    node({ id: 'run', kind: 'run', title: 'Generate presentation', status: 'running' }),
    node({ id: 'plan', kind: 'document', title: 'Release plan' }),
    node({ id: 'deck', kind: 'document', title: 'Sprint review' }),
  ],
  edges: [
    edge({ id: 'e-run-plan', fromId: 'run', toId: 'plan', relation: 'derived-from' }),
    edge({ id: 'e-transcript-meeting', fromId: 'transcript', toId: 'meeting', relation: 'derived-from' }),
    edge({ id: 'e-run-transcript', fromId: 'run', toId: 'transcript', relation: 'derived-from' }),
    edge({ id: 'e-run-deck', fromId: 'run', toId: 'deck', relation: 'produced' }),
  ],
};
const v2Fixture: WorkActivityV2Input = {
  efforts: [{
    id: 'effort',
    anchorNodeId: 'meeting',
    title: 'Sprint review',
    nodeIds: ['meeting', 'transcript', 'run', 'plan', 'deck'],
    edgeIds: graphFixture.edges.map((e) => e.id),
    contextNodeIds: [],
  }],
  // The shape the server actually sends: its own badge, excerpt, footer and
  // participants, and a preview handle per revision.
  details: [
    {
      nodeId: 'meeting',
      lines: ['08:30–09:00 · 30 min'],
      participants: [
        { id: 'dev-connor', label: 'Connor Hoehn' },
        { id: 'dev-frank', label: 'Frank Davis', avatarUrl: 'https://example.test/f.png' },
      ],
    },
    {
      nodeId: 'transcript',
      lines: ['Planning sync · 08:30–09:00', '2 speakers · 1 action item'],
      badge: 'Ready',
      excerpt: 'Release risks before noon',
    },
    { nodeId: 'run', summary: 'Creating the next revision', lines: ['Presentation agent · 3 tools'] },
    {
      nodeId: 'deck',
      summary: 'v3 generating · v2 available',
      footer: { label: 'First draft · 09:27', note: 'Shared' },
      artifact: {
        mediaKind: 'presentation',
        revisions: [{
          id: 'v2',
          label: 'v2',
          createdAt: '2026-09-21T13:27:00.000Z',
          previewHandle: 'deck.v2',
          anchors: [{ kind: 'slide', id: 's4', label: '4. Release readiness' }],
        }],
        pending: { revisionId: 'v3', attemptId: 'a3', label: 'v3', status: 'generating', startedAt: '2026-09-21T13:33:00.000Z', updatedAt: '2026-09-21T14:44:00.000Z' },
      },
    },
  ],
};

describe('splitting an effort into what it started from and what happened', () => {
  it('sends the zero-in-degree nodes to the context column, in the VISUAL direction', () => {
    const data = workActivityData({ ...graphFixture, v2: v2Fixture, now: NOW, timezone: 'UTC' });
    const [effort] = data.efforts;
    // Planning sync and Release plan are pointed at by nothing once the
    // derived-from arrows are turned around.
    expect([...(effort.contextNodeIds ?? [])].sort()).toEqual(['meeting', 'plan']);
    expect(effort.contextNodeIds).not.toContain('transcript');
    expect(effort.contextNodeIds).not.toContain('run');
    expect(effort.contextNodeIds).not.toContain('deck');
  });

  it('keeps whatever the server declared as context, even if the chain disagrees', () => {
    const declared = { ...v2Fixture, efforts: [{ ...v2Fixture.efforts[0], contextNodeIds: ['transcript'] }] };
    const data = workActivityData({ ...graphFixture, v2: declared, now: NOW, timezone: 'UTC' });
    expect(data.efforts[0].contextNodeIds).toContain('transcript');
    expect(data.efforts[0].contextNodeIds).toContain('meeting');
  });

  it('leaves a two-node effort alone — there is no chain to split', () => {
    const nodes = [
      node({ id: 'task', kind: 'task', title: 'WORK-144' }),
      node({ id: 'doc', kind: 'conversation', title: '#general' }),
    ];
    const edges = [edge({ id: 'e', fromId: 'doc', toId: 'task', relation: 'discussed' })];
    const v2: WorkActivityV2Input = {
      efforts: [{ id: 'e1', anchorNodeId: 'task', title: 'WORK-144', nodeIds: ['task', 'doc'], edgeIds: ['e'], contextNodeIds: [] }],
    };
    expect(workActivityData({ nodes, edges, v2, now: NOW, timezone: 'UTC' }).efforts[0].contextNodeIds).toBeUndefined();
  });

  it('turns runs-in and works-on around so the work item sits above its session', () => {
    const nodes = [
      node({ id: 'project', kind: 'project', title: 'WORK-144 · Coverage' }),
      node({ id: 'terminal', kind: 'terminal', title: 'Cloud terminal', status: 'running' }),
    ];
    const edges = [edge({ id: 'e-works-on', fromId: 'terminal', toId: 'project', relation: 'works-on' })];
    const v2: WorkActivityV2Input = {
      efforts: [{ id: 'e1', anchorNodeId: 'project', title: 'WORK-144 · Coverage', nodeIds: ['project', 'terminal'], edgeIds: ['e-works-on'], contextNodeIds: [] }],
    };
    const data = workActivityData({ nodes, edges, v2, now: NOW, timezone: 'UTC' });
    expect(data.reversedEdgeIds).toEqual(['e-works-on']);
    expect(data.efforts[0].contextNodeIds).toEqual(['project']);
    expect(data.details.project.emphasis).toBe('input');
    expect(data.details.terminal.emphasis).toBe('current');
  });
});

describe('what a card is allowed to say', () => {
  const data = () => workActivityData({ ...graphFixture, v2: v2Fixture, now: NOW, timezone: 'UTC' });

  it('shows a badge and an excerpt only where the server sent them', () => {
    const details = data().details;
    expect(details.transcript.badge).toBe('Ready');
    expect(details.transcript.excerpt).toBe('Release risks before noon');
    // A status word is not a badge: "Ready" on every meeting and document
    // says nothing, so nothing derives one.
    expect(details.meeting.badge).toBeUndefined();
    expect(details.deck.badge).toBeUndefined();
    expect(details.meeting.excerpt).toBeUndefined();
  });

  it('uses the server’s own footer and puts one on nothing else', () => {
    const details = data().details;
    expect(details.deck.footer).toEqual({ label: 'First draft · 09:27', note: 'Shared' });
    // Not an "Updated 16:47 · Shared" line on everything else.
    expect(details.meeting.footer).toBeUndefined();
    expect(details.transcript.footer).toBeUndefined();
    expect(details.run.footer).toBeUndefined();
  });

  it('repeats the server’s lines verbatim and never doubles the artifact summary', () => {
    const details = data().details;
    expect(details.meeting.lines).toEqual(['08:30–09:00 · 30 min']);
    expect(details.run.lines).toEqual(['Creating the next revision', 'Presentation agent · 3 tools']);
    expect(details.transcript.lines).toEqual(['Planning sync · 08:30–09:00', '2 speakers · 1 action item']);
    // The artifact's state line is the server's summary, not its footer.
    expect(details.deck.lines).toEqual(['v3 generating · v2 available']);
  });

  it('carries meeting participants through exactly as the source names them', () => {
    expect(data().details.meeting.participants).toEqual([
      { id: 'dev-connor', label: 'Connor Hoehn' },
      { id: 'dev-frank', label: 'Frank Davis', avatarUrl: 'https://example.test/f.png' },
    ]);
    expect(data().details.transcript.participants).toBeUndefined();
  });

  it('renders the revision cover, and each page its OWN preview', () => {
    const previewFor = vi.fn((handle?: string, alt?: string) => (handle ? `image:${handle}:${alt}` : undefined));
    const withPreview = workActivityData({ ...graphFixture, v2: v2Fixture, now: NOW, timezone: 'UTC', previewFor });
    const [revision] = withPreview.details.deck.artifact?.revisions ?? [];
    expect(previewFor).toHaveBeenCalledWith('deck.v2', 'Sprint review v2');
    expect(revision.preview).toBe('image:deck.v2:Sprint review v2');
    // `<revisionHandle>.<slideId>` — the page, not the cover. Sharing the
    // cover across pages meant a reader on slide 7 was looking at slide 1.
    expect(revision.slides?.map((slide) => slide.preview))
      .toEqual(['image:deck.v2.s4:Sprint review v2 4. Release readiness']);
  });

  it('gives two revisions’ page 2 two different handles, never one image', () => {
    const previewFor = vi.fn((handle?: string) => (handle ? `image:${handle}` : undefined));
    const twoRevisions = {
      ...v2Fixture,
      details: (v2Fixture.details ?? []).map((detail) => (detail.nodeId === 'deck'
        ? {
          ...detail,
          artifact: {
            ...detail.artifact!,
            revisions: [
              {
                id: 'v1', label: 'v1', createdAt: '2026-09-21T12:00:00.000Z', previewHandle: 'deck.v1',
                anchors: [
                  { kind: 'slide' as const, id: 's1', label: 'Cover' },
                  { kind: 'slide' as const, id: 's2', label: 'Progress' },
                ],
              },
              {
                id: 'v2', label: 'v2', createdAt: '2026-09-21T13:27:00.000Z', previewHandle: 'deck.v2',
                anchors: [
                  { kind: 'slide' as const, id: 's1', label: 'Cover' },
                  { kind: 'slide' as const, id: 's2', label: 'Progress' },
                ],
              },
            ],
          },
        }
        : detail)),
    };
    const built = workActivityData({ ...graphFixture, v2: twoRevisions, now: NOW, timezone: 'UTC', previewFor });
    const revisions = built.details.deck.artifact?.revisions ?? [];
    const pageTwo = revisions.map((revision) => revision.slides?.[1]?.preview);
    expect(pageTwo).toEqual(['image:deck.v1.s2', 'image:deck.v2.s2']);
    expect(pageTwo[0]).not.toBe(pageTwo[1]);
    // And neither page 2 is its own revision's cover.
    expect(pageTwo[0]).not.toBe(revisions[0].preview);
  });

  it('leaves a page without a preview when the revision has no handle to build one from', () => {
    const previewFor = vi.fn((handle?: string) => (handle ? `image:${handle}` : undefined));
    const noHandle = {
      ...v2Fixture,
      details: (v2Fixture.details ?? []).map((detail) => (detail.nodeId === 'deck'
        ? {
          ...detail,
          artifact: {
            ...detail.artifact!,
            revisions: detail.artifact!.revisions.map(({ previewHandle: _drop, ...rest }) => rest),
          },
        }
        : detail)),
    };
    const built = workActivityData({ ...graphFixture, v2: noHandle, now: NOW, timezone: 'UTC', previewFor });
    const [revision] = built.details.deck.artifact?.revisions ?? [];
    expect(revision.preview).toBeUndefined();
    expect((revision.slides ?? []).every((slide) => slide.preview === undefined)).toBe(true);
  });

  it('leaves a revision preview undefined rather than inventing a placeholder', () => {
    // No resolver, or a handle that has not arrived: the card shows nothing
    // where a deck would be, which is the honest state.
    for (const revision of data().details.deck.artifact?.revisions ?? []) {
      expect(revision.preview).toBeUndefined();
      expect((revision.slides ?? []).every((slide) => slide.preview === undefined)).toBe(true);
    }
    const unresolved = workActivityData({
      ...graphFixture, v2: v2Fixture, now: NOW, timezone: 'UTC', previewFor: () => undefined,
    });
    expect(unresolved.details.deck.artifact?.revisions[0].preview).toBeUndefined();
  });

  it('weights a card by its role, not by its lifecycle word', () => {
    const details = data().details;
    expect(details.run.emphasis).toBe('current');
    expect(details.deck.emphasis).toBe('current');
    expect(details.meeting.emphasis).toBe('input');
    expect(details.plan.emphasis).toBe('input');
    expect(details.transcript.emphasis).toBe('earlier');
  });
});

describe('newest work first', () => {
  const twoEfforts = (overrides: { terminalUpdatedAt?: string; observedAt?: string } = {}) => {
    const nodes = [
      node({ id: 'meeting', kind: 'meeting', title: 'Planning sync', updatedAt: '2026-09-21T13:02:00.000Z' }),
      node({ id: 'deck', kind: 'document', title: 'Sprint review', updatedAt: '2026-09-21T14:40:00.000Z' }),
      node({ id: 'project', kind: 'project', title: 'Coverage checks', updatedAt: '2026-09-21T13:15:00.000Z' }),
      node({
        id: 'terminal',
        kind: 'terminal',
        title: 'Cloud terminal',
        status: 'running',
        updatedAt: overrides.terminalUpdatedAt ?? '2026-09-21T13:39:00.000Z',
      }),
    ];
    const edges = [
      edge({ id: 'e-deck', fromId: 'meeting', toId: 'deck', relation: 'produced' }),
      edge({ id: 'e-terminal', fromId: 'terminal', toId: 'project', relation: 'works-on' }),
    ];
    const v2: WorkActivityV2Input = {
      // Snapshot order deliberately puts the OLDER effort first.
      efforts: [
        { id: 'coverage', anchorNodeId: 'project', title: 'Coverage checks', nodeIds: ['project', 'terminal'], edgeIds: ['e-terminal'], contextNodeIds: [] },
        { id: 'sprint', anchorNodeId: 'meeting', title: 'Sprint review', nodeIds: ['meeting', 'deck'], edgeIds: ['e-deck'], contextNodeIds: [] },
      ],
      ...(overrides.observedAt
        ? {
          operations: [{
            edgeId: 'e-terminal',
            processNodeId: 'terminal',
            attemptId: 'a1',
            observedAt: overrides.observedAt,
            expiresAt: '2026-09-21T23:00:00.000Z',
          }],
        }
        : {}),
    };
    return { nodes, edges, v2 };
  };

  it('puts the effort that moved most recently first, whatever order the snapshot used', () => {
    const data = workActivityData({ ...twoEfforts(), now: NOW, timezone: 'UTC' });
    expect(data.efforts.map((effort) => effort.title)).toEqual(['Sprint review', 'Coverage checks']);
  });

  it('counts an observed operation as the freshest thing that happened', () => {
    // The terminal's own row is old, but a lease was observed a minute ago.
    const data = workActivityData({
      ...twoEfforts({ terminalUpdatedAt: '2026-09-21T09:00:00.000Z', observedAt: '2026-09-21T14:44:00.000Z' }),
      now: NOW,
      timezone: 'UTC',
    });
    expect(data.efforts.map((effort) => effort.title)).toEqual(['Coverage checks', 'Sprint review']);
  });
});

describe('revisionSelectionOf', () => {
  const deck = node({ id: 'deck', kind: 'document', title: 'Brief' });
  const v1 = node({ id: 'deck-v1', kind: 'change', title: 'Brief · revision', startedAt: '2026-09-24T22:17:41.634Z' });
  const v2 = node({ id: 'deck-v2', kind: 'change', title: 'Brief · revision', startedAt: '2026-09-24T22:17:53.198Z' });
  const nodesById = { deck, 'deck-v1': v1, 'deck-v2': v2 };
  const edges = [edge({ id: 'e1', fromId: 'deck-v1', toId: 'deck', relation: 'edited' }), edge({ id: 'e2', fromId: 'deck-v2', toId: 'deck', relation: 'edited' })];
  const details = [{ nodeId: 'deck', artifact: { mediaKind: 'presentation', revisions: [
    { id: 'v1', label: 'v1', createdAt: '2026-09-24T22:17:41.634Z' }, { id: 'v2', label: 'v2', createdAt: '2026-09-24T22:17:53.198Z' },
  ] } }] as unknown as Parameters<typeof revisionSelectionOf>[3];

  it('opens the deck at the revision saved when the change started', () => {
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-v1' }, nodesById, edges, details)).toEqual({ kind: 'node', id: 'deck', revisionId: 'v1' });
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-v2' }, nodesById, edges, details)).toEqual({ kind: 'node', id: 'deck', revisionId: 'v2' });
  });
  it('opens an edit of the deck text at the revision it was made on (NFR #229)', () => {
    const edit = node({ id: 'deck-edit', kind: 'change', title: 'Document change', startedAt: '2026-09-24T22:31:48.564Z' });
    const early = node({ id: 'deck-early', kind: 'change', title: 'Document change', startedAt: '2026-09-24T22:00:00.000Z' });
    const withEdit = { ...nodesById, 'deck-edit': edit, 'deck-early': early };
    const editEdges = [...edges, edge({ id: 'e3', fromId: 'deck-edit', toId: 'deck', relation: 'edited' }), edge({ id: 'e4', fromId: 'deck-early', toId: 'deck', relation: 'edited' })];
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-edit' }, withEdit, editEdges, details)).toEqual({ kind: 'node', id: 'deck', revisionId: 'v2' });
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-early' }, withEdit, editEdges, details)).toBeNull();
  });
  it('leaves anything else alone', () => {
    expect(revisionSelectionOf({ kind: 'node', id: 'deck' }, nodesById, edges, details)).toBeNull();
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-v1' }, nodesById, [], details)).toBeNull();
    expect(revisionSelectionOf({ kind: 'node', id: 'deck-v1' }, nodesById, edges, [])).toBeNull();
    expect(revisionSelectionOf(null, nodesById, edges, details)).toBeNull();
  });
});
