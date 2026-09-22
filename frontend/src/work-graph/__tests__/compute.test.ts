import { describe, expect, it, vi } from 'vitest';
import {
  agentLoopRunIdFromPath,
  agentLoopRunPath,
  buildWorkComputeDetail,
  computeRuntimeOf,
  computeTaskTitle,
  computeTerminalPreview,
  isAgentLoopRoute,
  isComputeNode,
} from '../compute';
import type { AgentLoopView } from '../../hooks/useAgentLoop';
import type { ViewerWorkNode } from '../contracts';

function node(partial: Partial<ViewerWorkNode> & Pick<ViewerWorkNode, 'id' | 'kind'>): ViewerWorkNode {
  return {
    title: 'Run',
    status: 'running',
    disclosure: 'details',
    updatedAt: '2026-09-21T09:15:00.000Z',
    capabilities: [],
    ...partial,
  } as ViewerWorkNode;
}

function view(partial: Partial<AgentLoopView> = {}): AgentLoopView {
  return {
    runId: 'run-1',
    pipelineId: 'chat-agent-loop',
    status: 'running',
    label: 'auth-migration-3',
    environment: 'devbox:task',
    model: 'claude-sonnet-5',
    contextBudgetTokens: 200_000,
    contextTokens: 64_000,
    iterations: 4,
    lab: { sessionId: 'session-abcdefghijklmnopqrstuvwxyz012345', boxId: 'box-1', runtime: 'devbox' },
    steps: [
      { id: 's1', nodeId: 'agent:s1', title: 'Gather the failing tests', kind: 'agent', status: 'completed', iterations: 2, contextTokens: 30_000, tokensIn: 0, tokensOut: 0 },
      { id: 's2', nodeId: 'agent:s2', title: 'Say why they flake', kind: 'agent', status: 'running', iterations: 2, contextTokens: 64_000, tokensIn: 0, tokensOut: 0 },
    ],
    plan: { source: 'planner', steps: [{ id: 's1', title: 'Gather the failing tests', kind: 'agent' }] },
    artifacts: [],
    ...partial,
  };
}

describe('agentLoopRunIdFromPath', () => {
  it('reads the run out of the authorized run route', () => {
    expect(agentLoopRunIdFromPath('/pipelines/chat-agent-loop/runs/run-42')).toBe('run-42');
  });

  it('decodes an escaped run id', () => {
    expect(agentLoopRunIdFromPath('/pipelines/p/runs/run%2F42')).toBe('run/42');
  });

  it('refuses any other authorized route rather than guessing a segment', () => {
    expect(agentLoopRunIdFromPath('/documents/deck-1')).toBeNull();
    expect(agentLoopRunIdFromPath('/pipelines/p/runs/run-1/steps/s1')).toBeNull();
    expect(agentLoopRunIdFromPath('/pipelines/p/runs/')).toBeNull();
  });

  it('round-trips the path it would open', () => {
    expect(agentLoopRunIdFromPath(agentLoopRunPath(view()))).toBe('run-1');
  });
});

describe('isAgentLoopRoute', () => {
  it('is true only for a route naming the chat-agent-loop pipeline', () => {
    expect(isAgentLoopRoute('/pipelines/chat-agent-loop/runs/run-42')).toBe(true);
  });

  it('is false for a route naming a different pipeline — a seeded run is not an agent loop', () => {
    // The regression this guards: the "Generate presentation" run node
    // resolves an authorized `view-run` route just as validly as a loop run
    // does, but it must never be sent to `/api/agent-loops`.
    expect(isAgentLoopRoute('/pipelines/generate-presentation/runs/active-now-2026-09-22-run-9')).toBe(false);
  });

  it('is false for any non-run route', () => {
    expect(isAgentLoopRoute('/documents/deck-1')).toBe(false);
  });
});

describe('isComputeNode', () => {
  it('is true only for a process node the viewer may already read', () => {
    expect(isComputeNode(node({ id: 'n1', kind: 'run', capabilities: ['view-run'] }))).toBe(true);
    expect(isComputeNode(node({ id: 'n2', kind: 'terminal', capabilities: ['view-run'] }))).toBe(true);
    expect(isComputeNode(node({ id: 'n3', kind: 'agent', capabilities: ['view-run'] }))).toBe(true);
  });

  it('is false without the capability, so no exchange is attempted', () => {
    expect(isComputeNode(node({ id: 'n4', kind: 'run', capabilities: ['observe-terminal'] }))).toBe(false);
  });

  it('is false for a kind that is not a process', () => {
    expect(isComputeNode(node({ id: 'n5', kind: 'document', capabilities: ['view-run'] }))).toBe(false);
    expect(isComputeNode(undefined)).toBe(false);
  });
});

describe('computeTaskTitle', () => {
  it('names the step in flight', () => {
    expect(computeTaskTitle(view())).toBe('Say why they flake');
  });

  it('falls back to the first step when none is running', () => {
    expect(computeTaskTitle(view({
      steps: [{ id: 's1', nodeId: 'agent:s1', title: 'Only step', kind: 'agent', status: 'completed', iterations: 0, contextTokens: 0, tokensIn: 0, tokensOut: 0 }],
    }))).toBe('Only step');
  });

  it('falls back to the plan, then to the box name, and never invents one', () => {
    expect(computeTaskTitle(view({ steps: [] }))).toBe('Gather the failing tests');
    expect(computeTaskTitle(view({ steps: [], plan: { source: 'pending', steps: [] } }))).toBe('auth-migration-3');
  });
});

describe('computeTerminalPreview', () => {
  it('opens with the task as a prompt line and keeps the last frames only', () => {
    const events = Array.from({ length: 12 }, (_, i) => ({
      id: `e${i}`, at: '2026-09-21T09:20:00.000Z', kind: 'tool' as const, text: `frame ${i}`,
    }));
    const preview = computeTerminalPreview(view(), events, true);
    expect(preview.running).toBe(true);
    expect(preview.lines[0]).toEqual({ glyph: 'prompt', text: 'Say why they flake' });
    expect(preview.lines).toHaveLength(9);
    expect(preview.lines.at(-1)).toEqual({ glyph: 'step', text: 'frame 11' });
  });

  it('keeps one line per frame — a forty-line tool result is one row', () => {
    const preview = computeTerminalPreview(view(), [
      { id: 'e1', at: '2026-09-21T09:20:00.000Z', kind: 'result', text: 'done\nand\nmore' },
    ], false);
    expect(preview.lines[1]).toEqual({ glyph: 'done', text: 'done' });
  });

  it('shows the plan with pending glyphs when no frame has arrived yet', () => {
    const preview = computeTerminalPreview(view(), [], false);
    expect(preview.lines).toEqual([
      { glyph: 'prompt', text: 'Say why they flake' },
      { glyph: 'step', text: 'Gather the failing tests' },
      { glyph: 'step', text: 'Say why they flake' },
    ]);
  });
});

describe('computeRuntimeOf', () => {
  it('is a microVM once a session exists and local until then', () => {
    expect(computeRuntimeOf(view())).toBe('agentcore-microvm');
    expect(computeRuntimeOf(view({ lab: { runtime: 'pending' } }))).toBe('local');
  });
});

describe('buildWorkComputeDetail', () => {
  const base = {
    status: 'running' as const,
    steps: [],
    events: [],
    owner: { id: 'frank', name: 'Frank Davis' },
    shared: true,
  };

  it('carries the metrics the run reported', () => {
    const detail = buildWorkComputeDetail({ ...base, view: view({ costUsd: 0.0756 }) });
    expect(detail.metrics).toEqual({
      model: 'claude-sonnet-5', costUsd: 0.0756, contextTokens: 64_000, contextBudgetTokens: 200_000,
    });
    expect(detail.shared).toBe(true);
    expect(detail.label).toBe('auth-migration-3');
  });

  it('omits a cost the run never recorded rather than showing $0', () => {
    const detail = buildWorkComputeDetail({ ...base, view: view() });
    expect(detail.metrics).not.toHaveProperty('costUsd');
  });

  it('offers a shell only where the run actually has a session', () => {
    const onOpenShell = vi.fn();
    expect(buildWorkComputeDetail({ ...base, view: view(), onOpenShell }).onOpenShell).toBe(onOpenShell);
    const none = buildWorkComputeDetail({ ...base, view: view({ lab: { runtime: 'pending' } }), onOpenShell });
    expect(none.onOpenShell).toBeUndefined();
    expect(none.shell).toBeUndefined();
  });

  it('wires each artifact to the host download and nothing else', () => {
    const onDownload = vi.fn();
    const detail = buildWorkComputeDetail({
      ...base,
      view: view({ artifacts: [{ id: 'notes.md', name: 'notes.md', sizeBytes: 812 }] }),
      onDownload,
    });
    detail.artifacts[0]!.onDownload!();
    expect(onDownload).toHaveBeenCalledWith('notes.md', 'notes.md');
    expect(detail.artifacts[0]).toMatchObject({ id: 'notes.md', name: 'notes.md', sizeBytes: 812 });
    expect(detail.artifacts[0]).not.toHaveProperty('updatedAt');
  });

  it('leaves an artifact undownloadable when the host offered no route', () => {
    const detail = buildWorkComputeDetail({
      ...base, view: view({ artifacts: [{ id: 'notes.md', name: 'notes.md' }] }),
    });
    expect(detail.artifacts[0]!.onDownload).toBeUndefined();
  });

  it('copies the work item verbatim and omits it when the run named none', () => {
    const withItem = buildWorkComputeDetail({
      ...base,
      view: view({ workItem: { key: 'WORK-144', title: 'Flaky test triage', status: 'in progress', tags: ['tests'] } }),
    });
    expect(withItem.workItem).toEqual({
      key: 'WORK-144', title: 'Flaky test triage', status: 'in progress', tags: ['tests'],
    });
    expect(buildWorkComputeDetail({ ...base, view: view() }).workItem).toBeUndefined();
  });
});
