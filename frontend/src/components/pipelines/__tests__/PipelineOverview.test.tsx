// Tests for the idle right-rail overview.
//
// The rail is the first thing you see on an agent-authored pipeline, so what it
// says has to be true of the definition: the order has to be execution order,
// the counts have to agree with the list, and every row has to be able to take
// you to the node it names.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import PipelineOverview from '../canvas/PipelineOverview';
import type {
  NodeData,
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
  ValidationIssue,
} from '../../../types/pipeline';

function node(id: string, type: PipelineNode['type'] = 'llm'): PipelineNode {
  const data: NodeData =
    type === 'trigger'
      ? { type: 'trigger', triggerType: 'manual' }
      : {
          type: 'llm',
          provider: 'anthropic',
          model: 'x',
          systemPrompt: '',
          userPromptTemplate: '',
          streaming: false,
        };
  return { id, type, position: { x: 0, y: 0 }, data };
}

function edge(id: string, source: string, target: string): PipelineEdge {
  return { id, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

function def(nodes: PipelineNode[], edges: PipelineEdge[] = []): PipelineDefinition {
  return {
    id: 'pd',
    name: 'Nightly digest',
    version: 3,
    status: 'published',
    nodes,
    edges,
    triggerBindings: [],
    createdBy: 'u1',
    createdAt: '',
    updatedAt: '',
  };
}

describe('PipelineOverview', () => {
  it('names the pipeline and agrees with its own step list', () => {
    const d = def([node('t', 'trigger'), node('a'), node('b')], [edge('e1', 't', 'a')]);
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByText('Nightly digest')).toBeInTheDocument();
    expect(screen.getByText(/v3 · published/)).toBeInTheDocument();
    expect(screen.getByText(/3 steps/)).toBeInTheDocument();
    expect(screen.getAllByTestId(/^overview-step-/)).toHaveLength(3);
  });

  it('lists steps in execution order, not definition order', () => {
    // Authored last-to-first; the list should still read t, a, b.
    const d = def(
      [node('b'), node('a'), node('t', 'trigger')],
      [edge('e1', 't', 'a'), edge('e2', 'a', 'b')],
    );
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={vi.fn()} />);
    const ids = screen
      .getAllByTestId(/^overview-step-/)
      .map((el) => el.getAttribute('data-testid'));
    expect(ids).toEqual(['overview-step-t', 'overview-step-a', 'overview-step-b']);
  });

  it('says how the pipeline starts', () => {
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByText('Runs when someone presses Run.')).toBeInTheDocument();
  });

  it('says so when there is no trigger at all', () => {
    const d = def([node('a'), node('b')]);
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByText(/cannot start on its own/)).toBeInTheDocument();
  });

  it('flags a pipeline with steps but no edges', () => {
    const d = def([node('t', 'trigger'), node('a')]);
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByText(/not wired up/)).toBeInTheDocument();
  });

  it('selects the node when a step row is clicked', async () => {
    const onSelectNode = vi.fn();
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    render(<PipelineOverview definition={d} issues={[]} onSelectNode={onSelectNode} />);
    await userEvent.click(screen.getByTestId('overview-step-a'));
    expect(onSelectNode).toHaveBeenCalledWith('a');
  });

  it('shows validation issues and selects the node they name', async () => {
    const onSelectNode = vi.fn();
    const issues: ValidationIssue[] = [
      {
        code: 'NO_OUTGOING_EDGES',
        message: 'Node has no outgoing edges.',
        severity: 'warning',
        nodeId: 'a',
      },
    ];
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    render(<PipelineOverview definition={d} issues={issues} onSelectNode={onSelectNode} />);
    expect(screen.getByText('Node has no outgoing edges.')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('overview-issue-NO_OUTGOING_EDGES'));
    expect(onSelectNode).toHaveBeenCalledWith('a');
  });

  it('leads with errors and labels them as blocking', () => {
    const issues: ValidationIssue[] = [
      { code: 'NO_TRIGGER', message: 'warn me', severity: 'warning', nodeId: 'a' },
      { code: 'CYCLE_DETECTED', message: 'break me', severity: 'error', nodeId: 'a' },
    ];
    const d = def([node('t', 'trigger'), node('a')], [edge('e1', 't', 'a')]);
    render(<PipelineOverview definition={d} issues={issues} onSelectNode={vi.fn()} />);
    expect(screen.getByText('Blocking publish')).toBeInTheDocument();
    const rendered = screen.getAllByTestId(/^overview-issue-/).map((e) => e.getAttribute('data-testid'));
    expect(rendered[0]).toBe('overview-issue-CYCLE_DETECTED');
  });

  it('renders nothing alarming without a definition', () => {
    render(<PipelineOverview definition={null} issues={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByText('No pipeline loaded.')).toBeInTheDocument();
  });
});
