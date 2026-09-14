// The document's second dock. What is pinned: it OFFERS the bottom edge as a
// row (registers with `layout: 'row'`) without taking the call; it draws
// nothing until the call is docked there; and it lets go when the call ends.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { ActiveSessionApi } from '../../../contexts/activeSession';

const api = vi.hoisted(() => ({
  registered: [] as Array<{ id: string; label: string; layout?: string; element: HTMLElement | null }>,
  unregistered: [] as string[],
  activeDockId: null as string | null,
  phase: 'active' as string,
  dragging: false,
  dockTo: vi.fn(),
}));

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  useActiveSession: (): ActiveSessionApi => ({
    session: { inCall: api.phase === 'active', phase: api.phase, lobbyName: 'room:standup', roomSlug: 'standup', roomName: 'Standup', callId: 'c', participantCount: 2, inRoomNotOnCall: false } as never,
    registerDockTarget: (t) => { api.registered.push(t); return () => { api.unregistered.push(t.id); }; },
    activeDockId: api.activeDockId,
    dockTo: api.dockTo,
    dockDragging: api.dragging,
  }),
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));

import { DocumentBottomRowDock, DOC_BOTTOM_ROW_DOCK_ID } from '../DocumentEditorPage';

afterEach(() => { cleanup(); api.registered.length = 0; api.unregistered.length = 0; api.activeDockId = null; api.phase = 'active'; api.dragging = false; api.dockTo.mockClear(); });

describe('DocumentBottomRowDock', () => {
  it('offers the bottom edge as a row, and draws nothing until the call is docked there', () => {
    render(<DocumentBottomRowDock />);
    expect(api.registered).toHaveLength(1);
    expect(api.registered[0]).toMatchObject({ id: DOC_BOTTOM_ROW_DOCK_ID, layout: 'row', label: 'Bottom of this document' });
    expect(api.registered[0].element).toBeInstanceOf(HTMLElement);
    expect(screen.queryByTestId('doc-bottom-row-dock')).toBeNull();
    expect(api.dockTo).not.toHaveBeenCalled();
  });

  it('shows the bar with the live row inside once docked here', () => {
    api.activeDockId = DOC_BOTTOM_ROW_DOCK_ID;
    render(<DocumentBottomRowDock />);
    const bar = screen.getByTestId('doc-bottom-row-dock');
    // The host element the overlay portals into is mounted inside the bar.
    expect(bar.contains(api.registered[0].element)).toBe(true);
  });

  it('lets go of the call when it ends, and unregisters on unmount', () => {
    api.activeDockId = DOC_BOTTOM_ROW_DOCK_ID;
    api.phase = 'ended';
    const { unmount } = render(<DocumentBottomRowDock />);
    expect(api.dockTo).toHaveBeenCalledWith(null);
    unmount();
    // The mocked registrar is a new function per render, so the effect re-registers; what matters is that unmount released it.
    expect(api.unregistered).toContain(DOC_BOTTOM_ROW_DOCK_ID);
  });

  it('shows a ghost of itself only while the call is being dragged', () => {
    api.dragging = true;
    const { rerender } = render(<DocumentBottomRowDock />);
    const ghost = screen.getByTestId('doc-bottom-row-dock-ghost');
    expect(ghost.querySelector(`[data-call-dock-target="${DOC_BOTTOM_ROW_DOCK_ID}"]`)).not.toBeNull();
    api.dragging = false;
    rerender(<DocumentBottomRowDock />);
    expect(screen.queryByTestId('doc-bottom-row-dock-ghost')).toBeNull();
  });
});
