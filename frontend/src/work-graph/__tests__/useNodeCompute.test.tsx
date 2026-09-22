// A seeded pipeline run (`pipelineId !== 'chat-agent-loop'`) resolves a valid
// `view-run` route just like an agent loop does — the route only proves the
// viewer may open the run, not that `/api/agent-loops` has anything to say
// about it. This guards the fix for the "Generate presentation" node 404ing
// against `/api/agent-loops/<runId>`: the hook must not even ask.

import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityProvider } from '../../contexts/IdentityContext';
import { useNodeCompute } from '../useNodeCompute';
import type { ViewerWorkNode } from '../contracts';

function node(partial: Partial<ViewerWorkNode> & Pick<ViewerWorkNode, 'id' | 'kind'>): ViewerWorkNode {
  return {
    title: 'Generate presentation',
    status: 'running',
    disclosure: 'details',
    updatedAt: '2026-09-22T09:15:00.000Z',
    capabilities: ['view-run'],
    ...partial,
  } as ViewerWorkNode;
}

const owner = { id: 'connor', name: 'Connor' };

function wrapper({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <MemoryRouter>
      <IdentityProvider value={{ userId: 'connor', displayName: 'Connor', userEmail: null, idToken: 'tok', onSignOut: () => {} }}>
        {children}
      </IdentityProvider>
    </MemoryRouter>
  );
}

describe('useNodeCompute', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('never calls /api/agent-loops for a run whose route names a different pipeline', async () => {
    const exchangeAction = vi.fn().mockResolvedValue({
      kind: 'route',
      capability: 'view-run',
      path: '/pipelines/generate-presentation/runs/active-now-2026-09-22-run-9',
    });
    const { result } = renderHook(
      () => useNodeCompute({ api: { exchangeAction }, node: node({ id: 'n1', kind: 'run' }), timezone: 'America/New_York', owner }),
      { wrapper },
    );

    await waitFor(() => expect(exchangeAction).toHaveBeenCalled());
    expect(result.current.runId).toBeNull();
    expect(result.current.compute).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves the run id and fetches the loop only when the route names the chat-agent-loop pipeline', async () => {
    const exchangeAction = vi.fn().mockResolvedValue({
      kind: 'route',
      capability: 'view-run',
      path: '/pipelines/chat-agent-loop/runs/run-42',
    });
    fetchSpy.mockResolvedValue(new Response('{}', { status: 404 }));

    const { result } = renderHook(
      () => useNodeCompute({ api: { exchangeAction }, node: node({ id: 'n2', kind: 'run' }), timezone: 'America/New_York', owner }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.runId).toBe('run-42'));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/agent-loops/run-42'),
      expect.anything(),
    ));
  });

  it('never exchanges an action or fetches for a node without view-run', () => {
    const exchangeAction = vi.fn();
    act(() => {
      renderHook(
        () => useNodeCompute({ api: { exchangeAction }, node: node({ id: 'n3', kind: 'run', capabilities: [] }), timezone: 'America/New_York', owner }),
        { wrapper },
      );
    });
    expect(exchangeAction).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
