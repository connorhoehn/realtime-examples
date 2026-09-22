import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WorkGraph } from '@connorhoehn/ui-components/graph';
import { buildWorkActivityPresentation } from '../activity';
import type { ViewerWorkEdge, ViewerWorkNode } from '../contracts';

const NOW = Date.parse('2026-09-21T14:45:00.000Z');

const nodes: ViewerWorkNode[] = [
  { id: 'project-1', kind: 'project', title: 'Sprint review', status: 'idle', disclosure: 'summary', updatedAt: '2026-09-21T14:30:00.000Z', capabilities: [] },
  { id: 'agent-1', kind: 'agent', title: 'Draft the deck', status: 'running', disclosure: 'summary', updatedAt: '2026-09-21T14:40:00.000Z', capabilities: [] },
];
const edges: ViewerWorkEdge[] = [
  { id: 'e-1', fromId: 'project-1', toId: 'agent-1', relation: 'produced', status: 'running', disclosure: 'summary', updatedAt: '2026-09-21T14:40:00.000Z' },
];

function canvas(background?: 'ripple-grid' | 'plain') {
  const activity = buildWorkActivityPresentation({
    nodes, edges, now: NOW, day: '2026-09-21', timezone: 'UTC', mode: 'split',
    onWindowChange: vi.fn(), onViewChange: vi.fn(),
  });
  if (!activity) throw new Error('fixture produced no activity presentation');
  return render(
    <WorkGraph
      activity={activity}
      nodes={nodes}
      edges={edges}
      state="ready"
      selection={null}
      viewport={{ x: 0, y: 0, zoom: 1 }}
      onSelectionChange={vi.fn()}
      onViewportChange={vi.fn()}
      {...(background ? { background } : {})}
    />,
  );
}

describe('the activity canvas backdrop', () => {
  it('draws the white/grey ripple grid behind the nodes without the host asking', () => {
    // The host passes no `background` at all — this is the pinned library's
    // default, and a re-pin that silently dropped it would fail here.
    canvas();
    expect(screen.getByTestId('work-activity-canvas')).toHaveAttribute('data-background', 'ripple-grid');
    expect(screen.getByTestId('work-activity-ripple')).toBeInTheDocument();
  });

  it('can be turned off without changing anything else on the canvas', () => {
    canvas('plain');
    expect(screen.getByTestId('work-activity-canvas')).toHaveAttribute('data-background', 'plain');
    expect(screen.queryByTestId('work-activity-ripple')).toBeNull();
  });
});
