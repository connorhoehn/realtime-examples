import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkGraphProvider } from '../provider';
import { WorkGraphFullPageView, WorkGraphView } from '../WorkGraphView';
import type { WorkGraphComponentProps } from '../contracts';

const scope = { viewerId: 'reader', personId: 'owner', day: '2026-09-19', timezone: 'UTC' };

describe('shared work graph rendering', () => {
  it('keeps the graph transport stable when only gateway session metadata changes', () => {
    const send = vi.fn();
    const onMessage = vi.fn(() => vi.fn());
    const api = { getGraph: vi.fn() } as never;
    const transports: unknown[] = [];
    const graph = {
      scope: { personId: 'owner', day: '2026-09-19', timezone: 'UTC' },
      subscriptionGeneration: 'generation',
      nodes: {}, edges: {}, sources: {}, status: 'ready' as const,
    };
    const useWorkGraphHook = vi.fn((options: { transport: unknown }) => {
      transports.push(options.transport);
      return { graph, status: 'ready' as const, error: null, retry: vi.fn() };
    });
    const view = render(
      <WorkGraphProvider
        scope={scope}
        api={api}
        gateway={{ send, onMessage }}
        useWorkGraphHook={useWorkGraphHook as never}
      >
        <div />
      </WorkGraphProvider>,
    );

    view.rerender(
      <WorkGraphProvider
        scope={scope}
        api={api}
        gateway={{ send, onMessage, connectionState: 'connected' } as never}
        useWorkGraphHook={useWorkGraphHook as never}
      >
        <div />
      </WorkGraphProvider>,
    );

    expect(transports).toHaveLength(2);
    expect(transports[1]).toBe(transports[0]);
  });

  it.each([
    ['split', WorkGraphView],
    ['full', WorkGraphFullPageView],
  ] as const)('renders the same authorized graph body in %s mode', (_mode, View) => {
    const received = vi.fn();
    const Component = (props: WorkGraphComponentProps) => {
      received(props);
      return <div data-testid="work-graph-component" />;
    };
    const graph = {
      scope: { personId: 'owner', day: '2026-09-19', timezone: 'UTC' },
      subscriptionGeneration: 'generation',
      nodes: {
        node: {
          id: 'node', kind: 'document' as const, title: 'Visible title', status: 'running' as const,
          disclosure: 'summary' as const, updatedAt: '2026-09-19T12:00:00.000Z', capabilities: ['view-document' as const],
        },
      },
      edges: {},
      sources: {},
      status: 'ready' as const,
    };
    const useWorkGraphHook = vi.fn(() => ({ graph, status: 'ready' as const, error: null, retry: vi.fn() }));

    render(
      <WorkGraphProvider
        scope={scope}
        api={{ getGraph: vi.fn() } as never}
        gateway={{ send: vi.fn(), onMessage: vi.fn(() => vi.fn()) }}
        useWorkGraphHook={useWorkGraphHook}
      >
        <View
          component={Component}
          selection={{ kind: 'node', id: 'node' }}
          viewport={{ x: 9, y: 4, zoom: 1.2 }}
          onSelectionChange={vi.fn()}
          onViewportChange={vi.fn()}
        />
      </WorkGraphProvider>,
    );

    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      nodes: [graph.nodes.node],
      selection: { kind: 'node', id: 'node' },
      viewport: { x: 9, y: 4, zoom: 1.2 },
      state: 'ready',
    }));
  });
});

afterEach(() => { vi.useRealTimers(); });

describe('a handshake that never answers', () => {
  it('stops saying "loading" and offers a way out', () => {
    vi.useFakeTimers();
    const received = vi.fn();
    const Component = (props: WorkGraphComponentProps) => { received(props); return <div />; };
    const retry = vi.fn();
    const graph = {
      scope: { personId: 'owner', day: '2026-09-19', timezone: 'UTC' },
      subscriptionGeneration: 'generation',
      nodes: {}, edges: {}, sources: {}, status: 'loading' as const,
    };
    render(
      <WorkGraphProvider
        scope={scope}
        api={{ getGraph: vi.fn() } as never}
        gateway={{ send: vi.fn(), onMessage: vi.fn(() => vi.fn()) }}
        useWorkGraphHook={vi.fn(() => ({ graph, status: 'loading' as const, error: null, retry }))}
      >
        <WorkGraphView
          component={Component}
          selection={null}
          viewport={{ x: 0, y: 0, zoom: 1 }}
          onSelectionChange={vi.fn()}
          onViewportChange={vi.fn()}
        />
      </WorkGraphProvider>,
    );

    expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'loading' }));
    act(() => { vi.advanceTimersByTime(20_000); });
    // "Loading shared work…" forever tells the reader nothing and offers them
    // nothing; this says what happened and hands back Retry.
    expect(received).toHaveBeenLastCalledWith(expect.objectContaining({
      state: 'error',
      errorMessage: 'Shared work is unavailable.',
      onRetry: retry,
    }));
  });
});
