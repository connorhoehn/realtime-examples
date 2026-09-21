import { describe, expect, it } from 'vitest';
import {
  authorizedOpenCapability,
  isSafeWorkGraphActionPath,
  parseWorkGraphActionResponse,
  workGraphActionTarget,
  workGraphDrilldownDestination,
  workGraphDrilldownPath,
} from '../drilldowns';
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

  it.each(['/documents/doc-1', '/pipelines/run-1', '/compute/session-1'])('accepts same-origin action path %s', (path) => {
    expect(isSafeWorkGraphActionPath(path)).toBe(true);
  });

  it.each([
    'documents/doc-1',
    '//evil.test/doc-1',
    '/\\evil.test/doc-1',
    'https://evil.test/doc-1',
    '/documents/doc-1?token=secret',
    '/documents/doc-1#fragment',
  ])('rejects unsafe action path %s', (path) => {
    expect(isSafeWorkGraphActionPath(path)).toBe(false);
  });

  it('routes ordinary drilldowns and requires an explicit control request for control sessions', () => {
    const route = parseWorkGraphActionResponse(
      { kind: 'route', capability: 'view-run', path: '/pipelines/run-1' },
      'view-run',
    );
    const observe = parseWorkGraphActionResponse({
      kind: 'source-session', capability: 'observe-terminal', sessionId: 'session-1',
      connectPath: '/compute/sessions/session-1', expiresAt: '2026-09-19T18:00:00.000Z',
    }, 'observe-terminal');

    expect(route && workGraphDrilldownDestination(route)).toEqual({
      kind: 'route', path: '/pipelines/run-1',
    });
    expect(observe && workGraphDrilldownDestination(observe)).toEqual({
      kind: 'source-session', path: '/compute/sessions/session-1', sessionId: 'session-1',
      expiresAt: '2026-09-19T18:00:00.000Z',
    });
    const control = parseWorkGraphActionResponse({
      kind: 'source-session', capability: 'control-terminal', sessionId: 'session-2',
      connectPath: '/compute/sessions/session-2', expiresAt: '2026-09-19T18:00:00.000Z',
    }, 'control-terminal');
    expect(control).not.toBeNull();
    expect(control && workGraphDrilldownDestination(control)).toBeNull();
    expect(control && workGraphDrilldownDestination(control, 'control-terminal')).toEqual({
      kind: 'source-session', path: '/compute/sessions/session-2', sessionId: 'session-2',
      expiresAt: '2026-09-19T18:00:00.000Z',
    });
    expect(workGraphDrilldownDestination({
      kind: 'route', capability: 'control-terminal', path: '/compute/control/session-2',
    })).toBeNull();
  });
});

describe('carrying a revision without breaking the exchange', () => {
  it('exchanges the node alone, because the action route rejects any other key', () => {
    expect(workGraphActionTarget({
      kind: 'node', id: 'wg_node_deck', revisionId: 'v2', anchorId: 'slide-4',
    })).toEqual({ kind: 'node', id: 'wg_node_deck' });
    expect(workGraphActionTarget({ kind: 'edge', id: 'wg_edge_1' }))
      .toEqual({ kind: 'edge', id: 'wg_edge_1' });
  });

  it('deep-links the authorized route to the revision and anchor the reader had open', () => {
    expect(workGraphDrilldownPath('/documents/deck-1', {
      kind: 'node', id: 'wg_node_deck', revisionId: 'v2', anchorId: 'slide-4',
    })).toBe('/documents/deck-1?revision=v2&anchor=slide-4');
    expect(workGraphDrilldownPath('/documents/deck-1', {
      kind: 'node', id: 'wg_node_deck', revisionId: 'v2',
    })).toBe('/documents/deck-1?revision=v2');
    expect(workGraphDrilldownPath('/documents/deck-1', { kind: 'node', id: 'wg_node_deck' }))
      .toBe('/documents/deck-1');
    expect(workGraphDrilldownPath('/social/recordings/rec-1', { kind: 'edge', id: 'wg_edge_1' }))
      .toBe('/social/recordings/rec-1');
  });
});
