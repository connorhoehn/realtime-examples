// Pins the document gutter's video dock: when it exists at all, what it will
// accept, and what a drop into it does.
//
// The bug this guards against is a dock that takes ANY drag. `dataTransfer`
// is the only thing a drop handler can inspect, and a slot that ignores it
// relocates the call when the user drags a paragraph past the gutter. The
// load-bearing assertion is the negative one: a drop without the call's own
// dataTransfer type must leave the video exactly where it was.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { CALL_DOCK_DRAG_TYPE } from '@connorhoehn/ui-components/video';

import type {
  ActiveSession,
  ActiveSessionApi,
  ActiveSessionPhase,
  VideoDockTarget,
} from '../../../contexts/activeSession';
import { NO_ACTIVE_SESSION } from '../../../contexts/activeSession';

// The session, faked at the hook boundary — mounting the real provider would
// drag in a hangout machine and an SFU, and the dock depends on neither.
let hookImpl: (() => ActiveSessionApi) | undefined;

vi.mock('../../../providers/HangoutDomainProvider', () => ({
  get useActiveSession() {
    return hookImpl;
  },
  HangoutDomainProvider: ({ children }: { children: React.ReactNode }) => children,
  HangoutDomainOverlays: () => null,
  useHangoutDomain: () => null,
  useHangoutDomainOptional: () => null,
}));

const dockTo = vi.fn();
const registerDockTarget = vi.fn((_t: VideoDockTarget) => () => {});
const onStartLocal = vi.fn();
const onCloseLocal = vi.fn();

const DOCK_ID = 'doc-editor-gutter';

function withSession(s: ActiveSession, activeDockId: string | null = null) {
  hookImpl = () => ({ session: s, registerDockTarget, activeDockId, dockTo });
}

/** A call this tab is on, at whichever phase the test cares about. */
function callAt(phase: ActiveSessionPhase): ActiveSession {
  return {
    ...NO_ACTIVE_SESSION,
    phase,
    inCall: phase === 'active',
    lobbyName: 'lobby-42',
    callId: 'call-42',
    participantCount: 2,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hookImpl = undefined;
});
afterEach(() => cleanup());

import { DocumentCallAffordance } from '../DocumentEditorPage';

function renderAffordance() {
  return render(
    <DocumentCallAffordance
      showVideoCall={false}
      onStartLocal={onStartLocal}
      onCloseLocal={onCloseLocal}
    />,
  );
}

const slot = () => screen.queryByTestId('doc-call-dock');

/** A drag carrying whatever `types` the test wants to simulate. */
function dropOn(el: Element, types: string[]) {
  fireEvent.drop(el, {
    dataTransfer: { types, getData: () => JSON.stringify({ callId: 'call-42' }) },
  });
}

describe('the document gutter dock', () => {
  it('renders nothing on an ordinary document', () => {
    withSession({ ...NO_ACTIVE_SESSION });
    renderAffordance();

    // Not hidden — absent. An empty video frame on every page is a permanent
    // advertisement for a feature that is not running.
    expect(slot()).toBeNull();
  });

  it('appears and offers to take the call once one is live', () => {
    withSession(callAt('active'));
    renderAffordance();

    expect(slot()).not.toBeNull();
    expect(slot()).toHaveAttribute('data-docked', 'false');
    expect(screen.getByTestId('doc-call-dock-dropzone')).toBeInTheDocument();
  });

  it('accepts a drop that carries the call', () => {
    withSession(callAt('active'));
    renderAffordance();

    dropOn(slot()!, [CALL_DOCK_DRAG_TYPE]);
    expect(dockTo).toHaveBeenCalledWith(DOCK_ID);
  });

  it('ignores a drop that carries anything else', () => {
    withSession(callAt('active'));
    renderAffordance();

    dropOn(slot()!, ['text/plain', 'Files']);
    expect(dockTo).not.toHaveBeenCalled();
  });

  it('pops the call back out when the undock control is used', () => {
    withSession(callAt('active'), DOCK_ID);
    renderAffordance();

    expect(slot()).toHaveAttribute('data-docked', 'true');
    fireEvent.click(screen.getByTestId('doc-call-dock-undock'));
    expect(dockTo).toHaveBeenCalledWith(null);
  });
});

describe('what the widget is given to portal into', () => {
  it('offers ONE element for the call video, and the same one across a dock', () => {
    withSession(callAt('active'));
    const { rerender } = renderAffordance();
    const offered = registerDockTarget.mock.calls[0][0].element;
    expect(offered).toBeInstanceOf(HTMLElement);

    // Re-registering with a NEW element on every dock would defeat the point:
    // React reconciles a portal by its container, so a changed container
    // remounts the video and tears the MediaStream down.
    withSession(callAt('active'), DOCK_ID);
    rerender(
      <DocumentCallAffordance
        showVideoCall={false}
        onStartLocal={onStartLocal}
        onCloseLocal={onCloseLocal}
      />,
    );

    for (const [target] of registerDockTarget.mock.calls) {
      expect(target.element).toBe(offered);
    }
    // Docked, that same node is now inside the slot's content area.
    expect(screen.getByTestId('doc-call-dock-content')).toContainElement(offered as HTMLElement);
  });

  it('lets go of a call that ended while it was docked', () => {
    // Otherwise the gutter keeps an empty frame open after the hang-up.
    withSession({ ...NO_ACTIVE_SESSION, phase: 'ended' }, DOCK_ID);
    renderAffordance();
    expect(dockTo).toHaveBeenCalledWith(null);
  });
});

describe('no provider at all', () => {
  it('mounts, and shows no dock, when the session hook is missing', () => {
    hookImpl = undefined;
    const { container } = renderAffordance();

    // The button no longer lives here — it moved into DocumentHeader. What
    // this test still guards is that the DOCK degrades safely with no
    // provider: the component mounts, and offers no slot because there is no
    // session that could put a call in it.
    expect(container.firstChild).not.toBeNull();
    expect(slot()).toBeNull();
  });
});
