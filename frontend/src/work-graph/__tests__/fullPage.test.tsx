import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSidePanelApi, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { WorkGraphFullPage } from '../WorkGraphFullPage';

const captured = vi.hoisted(() => ({
  panel: null as ChatSidePanelRef | null,
  api: null as ChatSidePanelApi | null,
  fullPage: false,
  referenceChannel: undefined as string | null | undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({ useIdentityContext: () => ({ userId: 'viewer', idToken: 'token' }) }));

vi.mock('../WorkGraphPanel', () => ({
  ActiveWorkGraphPanel: ({ panel, api, fullPage, referenceChannel }: {
    panel: ChatSidePanelRef; api: ChatSidePanelApi; fullPage?: boolean; referenceChannel?: string | null;
  }) => {
    captured.panel = panel;
    captured.api = api;
    captured.fullPage = !!fullPage;
    captured.referenceChannel = referenceChannel;
    return <div data-testid="authorized-work-graph-panel" />;
  },
}));

function renderPath(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/social/work-graph/:personId" element={<WorkGraphFullPage />} />
        <Route path="/social/chat" element={<div data-testid="chat-route" />} />
        <Route path="/social/chat/dm/:peers" element={<div data-testid="dm-route" />} />
        <Route path="/social/chat/c/:channel" element={<div data-testid="channel-route" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  captured.panel = null;
  captured.api = null;
  captured.fullPage = false;
  captured.referenceChannel = undefined;
});

describe('standalone Work Graph route', () => {
  it('translates a direct full-page link into the existing authorized panel contract', () => {
    renderPath('/social/work-graph/person%3Aada?day=2026-09-19&timezone=America%2FNew_York&selectionKind=edge&selectionId=edge%3A1');

    expect(screen.getByTestId('work-graph-full-page')).toBeInTheDocument();
    expect(screen.getByTestId('authorized-work-graph-panel')).toBeInTheDocument();
    expect(captured.fullPage).toBe(true);
    expect(captured.panel).toEqual({
      kind: 'work-graph',
      id: 'person:ada',
      params: {
        day: '2026-09-19',
        timezone: 'America/New_York',
        selectionKind: 'edge',
        selectionId: 'edge:1',
      },
    });
  });

  it('passes malformed links to the panel as disabled invalid state instead of inventing a scope', () => {
    renderPath('/social/work-graph/person%3Aada?day=not-a-day&timezone=UTC');
    expect(captured.panel).toEqual({ kind: 'work-graph', id: 'person:ada', params: {} });
  });

  it('draws no header of its own: the panel title names the tab, and close is the panel’s', () => {
    renderPath('/social/work-graph/person%3Aada?day=2026-09-19&timezone=UTC');
    act(() => captured.api?.setTitle('Ada’s active work'));
    expect(document.title).toBe('Ada’s active work');
    expect(screen.queryByText('Ada’s active work')).toBeNull();
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();

    act(() => captured.api?.close());
    expect(screen.getByTestId('chat-route')).toBeInTheDocument();
  });

  it('closes to chat by default', () => {
    renderPath('/social/work-graph/person%3Aada?day=2026-09-19&timezone=UTC');

    act(() => captured.api?.close());
    expect(screen.getByTestId('chat-route')).toBeInTheDocument();
  });

  it('closes back into the conversation the graph was opened from', () => {
    renderPath('/social/work-graph/dev-carol?day=2026-09-19&timezone=UTC&from=%2Fsocial%2Fchat%2Fdm%2Fdev-carol');
    act(() => captured.api?.close());
    expect(screen.getByTestId('dm-route')).toBeInTheDocument();
  });

  it('refuses an off-site return destination and falls back to the conversation list', () => {
    renderPath('/social/work-graph/dev-carol?day=2026-09-19&timezone=UTC&from=https%3A%2F%2Fevil.test%2Fx');
    act(() => captured.api?.close());
    expect(screen.getByTestId('chat-route')).toBeInTheDocument();
  });

  it('binds a reference made on this page to the originating conversation', () => {
    renderPath('/social/work-graph/dev-carol?day=2026-09-19&timezone=UTC&from=%2Fsocial%2Fchat%2Fdm%2Fdev-carol');
    expect(captured.referenceChannel).toBe('chat:dm:dev-carol:viewer');

    renderPath('/social/work-graph/dev-carol?day=2026-09-19&timezone=UTC&from=%2Fsocial%2Fchat%2Fc%2Fgeneral');
    expect(captured.referenceChannel).toBe('general');

    // Nothing to bind to without an originating conversation.
    renderPath('/social/work-graph/dev-carol?day=2026-09-19&timezone=UTC');
    expect(captured.referenceChannel).toBeNull();
  });
});
