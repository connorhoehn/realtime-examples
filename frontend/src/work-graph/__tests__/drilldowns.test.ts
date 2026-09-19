import { describe, expect, it } from 'vitest';
import { authorizedOpenCapability } from '../drilldowns';
import type { ViewerWorkEdge, ViewerWorkNode } from '../contracts';

const baseNode: ViewerWorkNode = {
  id: 'node-1', kind: 'terminal', title: 'Terminal', status: 'running', disclosure: 'summary',
  updatedAt: '2026-09-19T00:00:00.000Z', capabilities: [],
};

describe('source-approved drilldown selection', () => {
  it('opens a terminal only through observe even when control is also granted', () => {
    const node = { ...baseNode, capabilities: ['control-terminal', 'observe-terminal'] } satisfies ViewerWorkNode;
    expect(authorizedOpenCapability({ kind: 'node', id: node.id }, [node], [])).toBe('observe-terminal');
  });

  it('does not treat control-only terminal capability as permission to open a shell', () => {
    const node = { ...baseNode, capabilities: ['control-terminal'] } satisfies ViewerWorkNode;
    expect(authorizedOpenCapability({ kind: 'node', id: node.id }, [node], [])).toBeNull();
  });

  it('returns no action for unavailable or unauthorized selections', () => {
    const edge: ViewerWorkEdge = {
      id: 'edge-1', fromId: 'a', toId: 'b', relation: 'works-on', status: 'running',
      disclosure: 'summary', updatedAt: '2026-09-19T00:00:00.000Z', capabilities: [],
    };
    expect(authorizedOpenCapability({ kind: 'edge', id: edge.id }, [], [edge])).toBeNull();
    expect(authorizedOpenCapability({ kind: 'node', id: 'missing' }, [], [edge])).toBeNull();
  });
});
