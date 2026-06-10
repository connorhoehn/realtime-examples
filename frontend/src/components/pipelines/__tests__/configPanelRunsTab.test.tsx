// frontend/src/components/pipelines/__tests__/configPanelRunsTab.test.tsx
//
// Unit coverage for the per-node Runs tab inside ConfigPanel. Verifies that:
//   - Only runs touching the selected node (run.steps[nodeId] exists) are
//     listed; runs that never reached the node are filtered out.
//   - When no run has touched the node, the empty-state copy is the
//     publish-aware guidance shipped in 3b9ac729 (Wave 11 UX polish):
//     draft pipelines say "Publish this pipeline first, then run it to see
//     results here." while published ones say "Click ▶ Run in the toolbar
//     to see results here."
//
// Renders ConfigPanel directly with stubbed PipelineEditorContext +
// PipelineRunsContext provider values so the test exercises the filter
// logic without booting the full editor page.

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ReactNode } from 'react';
import ConfigPanel from '../canvas/ConfigPanel';
import {
  PipelineEditorContext,
  type PipelineEditorValue,
} from '../context/PipelineEditorContext';
import {
  PipelineRunsContext,
  type PipelineRunsValue,
} from '../context/PipelineRunsContext';
import type {
  PipelineDefinition,
  PipelineNode,
  PipelineRun,
} from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeLLMNode(id: string): PipelineNode {
  return {
    id,
    type: 'llm',
    position: { x: 0, y: 0 },
    data: {
      type: 'llm',
      provider: 'bedrock',
      model: 'claude-sonnet-4-6',
      systemPrompt: 'sys',
      userPromptTemplate: '{{ctx}}',
      temperature: 0.5,
      maxTokens: 1024,
      streaming: true,
    },
  };
}

function makeDefinition(id: string, nodes: PipelineNode[]): PipelineDefinition {
  return {
    id,
    name: 'Test',
    version: 1,
    status: 'draft',
    nodes,
    edges: [],
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    createdBy: 'tester',
  };
}

function makeRun(
  id: string,
  pipelineId: string,
  startedAt: string,
  steps: Record<string, { nodeId: string; status: 'completed' | 'failed' | 'running' }>,
): PipelineRun {
  return {
    id,
    pipelineId,
    pipelineVersion: 1,
    status: 'completed',
    triggeredBy: { userId: 'u', triggerType: 'manual', payload: {} },
    ownerNodeId: 'local',
    startedAt,
    currentStepIds: [],
    steps,
    context: {},
  };
}

function makeEditorValue(
  definition: PipelineDefinition,
  selectedNodeId: string,
): PipelineEditorValue {
  return {
    definition,
    dirty: false,
    selectedNodeId,
    setSelectedNodeId: vi.fn(),
    addNode: vi.fn(() => 'new'),
    updateNode: vi.fn(),
    updateNodeData: vi.fn(),
    removeNode: vi.fn(),
    duplicateNodes: vi.fn(() => []),
    addEdge: vi.fn(() => 'edge-1'),
    removeEdge: vi.fn(),
    setPositions: vi.fn(),
    save: vi.fn(),
    publish: vi.fn(),
    revert: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    rename: vi.fn(),
    setIcon: vi.fn(),
    setTags: vi.fn(),
  };
}

function makeRunsValue(runs: Record<string, PipelineRun>): PipelineRunsValue {
  return {
    runs,
    activeRunIds: [],
    triggerRun: vi.fn(async () => 'r'),
    triggerDebugRun: vi.fn(async () => 'r'),
    cancelRun: vi.fn(),
    resolveApproval: vi.fn(),
    resolveBreakpoint: vi.fn(),
    applyContextPatch: vi.fn(),
    revertContextPatch: vi.fn(async () => {}),
    retryFromStep: vi.fn(async () => {}),
    ingestRun: vi.fn(),
  };
}

interface RenderOpts {
  editor: PipelineEditorValue;
  runs: PipelineRunsValue;
}

function renderPanel({ editor, runs }: RenderOpts) {
  return render(
    <MemoryRouter>
      <PipelineEditorContext.Provider value={editor}>
        <PipelineRunsContext.Provider value={runs}>
          <ConfigPanel />
        </PipelineRunsContext.Provider>
      </PipelineEditorContext.Provider>
    </MemoryRouter>,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ConfigPanel — Runs tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('lists only runs that touched the selected node, sorted newest-first', () => {
    const nodeA = makeLLMNode('node-A');
    const nodeB = makeLLMNode('node-B');
    const def = makeDefinition('pipe-1', [nodeA, nodeB]);

    // Three runs:
    //   run-touched-old: touched node-A (older)
    //   run-touched-new: touched node-A (newer)  — both should render
    //   run-other:       touched only node-B     — must be filtered out
    const runs: Record<string, PipelineRun> = {
      'run-touched-old': makeRun('run-touched-old', 'pipe-1', '2026-04-01T00:00:00.000Z', {
        'node-A': { nodeId: 'node-A', status: 'completed' },
      }),
      'run-touched-new': makeRun('run-touched-new', 'pipe-1', '2026-04-02T00:00:00.000Z', {
        'node-A': { nodeId: 'node-A', status: 'failed' },
      }),
      'run-other': makeRun('run-other', 'pipe-1', '2026-04-03T00:00:00.000Z', {
        'node-B': { nodeId: 'node-B', status: 'completed' },
      }),
    };

    renderPanel({
      editor: makeEditorValue(def, 'node-A'),
      runs: makeRunsValue(runs),
    });

    // Switch to the Runs tab.
    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));

    // Touching runs render; non-touching does not.
    expect(
      screen.getByTestId('config-panel-run-row-run-touched-new'),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('config-panel-run-row-run-touched-old'),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId('config-panel-run-row-run-other'),
    ).toBeNull();

    // Newest first: the new run appears before the old in document order.
    const tab = screen.getByTestId('config-panel-runs-tab');
    const rows = tab.querySelectorAll('[data-testid^="config-panel-run-row-"]');
    expect(rows[0].getAttribute('data-testid')).toBe(
      'config-panel-run-row-run-touched-new',
    );
    expect(rows[1].getAttribute('data-testid')).toBe(
      'config-panel-run-row-run-touched-old',
    );
  });

  test('renders empty-state copy when no runs touched the selected node', () => {
    const nodeA = makeLLMNode('node-A');
    const def = makeDefinition('pipe-1', [nodeA]);

    // A run exists for the pipeline, but it never reached node-A.
    const runs: Record<string, PipelineRun> = {
      'run-other-node': makeRun('run-other-node', 'pipe-1', '2026-04-01T00:00:00.000Z', {
        'some-other-node': { nodeId: 'some-other-node', status: 'completed' },
      }),
    };

    // Draft pipeline → publish-first guidance (3b9ac729 publish-aware copy).
    const { unmount } = renderPanel({
      editor: makeEditorValue(def, 'node-A'),
      runs: makeRunsValue(runs),
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));

    expect(
      screen.getByText(/Publish this pipeline first, then run it to see results here\./i),
    ).toBeInTheDocument();
    // The previous misleading copy must be gone.
    expect(screen.queryByText(/^No runs yet\.$/)).toBeNull();
    // No run rows render either way.
    expect(screen.queryByTestId('config-panel-run-row-run-other-node')).toBeNull();

    // Published pipeline → run-it guidance instead.
    unmount();
    renderPanel({
      editor: makeEditorValue({ ...def, status: 'published' }, 'node-A'),
      runs: makeRunsValue(runs),
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    expect(
      screen.getByText(/Click ▶ Run in the toolbar to see results here\./i),
    ).toBeInTheDocument();
  });

  test('filters by run.pipelineId so cross-pipeline runs do not leak in', () => {
    const nodeA = makeLLMNode('node-A');
    const def = makeDefinition('pipe-1', [nodeA]);

    // Two runs touching node-A but only one is for the current pipeline.
    const runs: Record<string, PipelineRun> = {
      'run-mine': makeRun('run-mine', 'pipe-1', '2026-04-01T00:00:00.000Z', {
        'node-A': { nodeId: 'node-A', status: 'completed' },
      }),
      'run-foreign': makeRun('run-foreign', 'pipe-2', '2026-04-02T00:00:00.000Z', {
        'node-A': { nodeId: 'node-A', status: 'completed' },
      }),
    };

    renderPanel({
      editor: makeEditorValue(def, 'node-A'),
      runs: makeRunsValue(runs),
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));

    expect(screen.getByTestId('config-panel-run-row-run-mine')).toBeInTheDocument();
    expect(screen.queryByTestId('config-panel-run-row-run-foreign')).toBeNull();
  });
});
