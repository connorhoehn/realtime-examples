// frontend/src/providers/__tests__/activeSession.test.tsx
//
// Gates on the activeSession selector + video dock registry that
// HangoutDomainProvider publishes (see contexts/activeSession.ts).
//
// The bug these protect against is a page believing it is on a call before
// the call exists: `inCall` must stay false through 'connecting', and a
// dock target must stop being "active" the moment its page unmounts.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';

// ── Module doubles ──────────────────────────────────────────────────
// The provider imports the whole call-overlay surface at module scope
// (HangoutOverlay pulls the SFU client in). None of it is rendered here —
// only <HangoutDomainProvider> is mounted — so stub it out.
// The overlay's onClose is how a hang-up reaches the provider; keep it.
let overlayOnClose: (() => void) | null = null;
vi.mock('../../components/hangout/HangoutOverlay', () => ({
  HangoutOverlay: (p: { onClose: () => void }) => { overlayOnClose = p.onClose; return null; },
}));
vi.mock('../../components/hangout/CallEndedNotice', () => ({ CallEndedNotice: () => null }));
vi.mock('../../components/hangout/IncomingCallToast', () => ({ IncomingCallToast: () => null }));
vi.mock('../../components/hangout/ResumeCallController', () => ({ ResumeCallController: () => null }));
vi.mock('../../components/hangout/ActiveCallDiscoveryController', () => ({ ActiveCallDiscoveryController: () => null }));
// The document call's controller has its own tests; here it is a pass-through.
vi.mock('../../components/doc-editor/call/DocumentCallController', () => ({ DocumentCallController: ({ children }: { children: unknown }) => children }));
vi.mock('../../contexts/PresenceContext', () => ({ usePresenceContextOptional: () => null }));

// Gateway frame handlers registered by the provider, so tests can push
// `call` envelopes the way the gateway would.
const handlers: Array<(msg: unknown) => void> = [];
const dispatch = (msg: unknown) => act(() => { for (const h of [...handlers]) h(msg); });

vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    connectionState: 'connected',
    sendMessage: () => { /* */ },
    onMessage: (h: (msg: unknown) => void) => {
      handlers.push(h);
      return () => {
        const i = handlers.indexOf(h);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
  }),
}));

// idToken stays null: it gates the `?joinRoom=` deep-link and the call
// Service Worker effects, neither of which is under test here.
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'me', idToken: null, displayName: 'Me' }),
}));

vi.mock('@connorhoehn/ui-components/shared', () => ({ useToast: () => ({ toast: () => { /* */ } }) }));

vi.mock('../../hooks/useRoomsSubscription', () => ({
  useRoomsSubscription: () => ({
    subscribeRoomEvents: () => () => { /* */ },
    subscribeRoomsIndex: () => () => { /* */ },
  }),
}));

vi.mock('@connorhoehn/realtime-modules/client/hangout-rooms', () => ({
  RoomApiError: class RoomApiError extends Error { status = 0; },
  joinRoom: vi.fn(),
  useHangoutRooms: () => ({
    rooms: [{ slug: 'standup', name: 'Daily Standup' }],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    createRoom: vi.fn(),
    archiveRoom: vi.fn(),
    joinRoom: vi.fn(),
  }),
}));

import { HangoutDomainOverlays, HangoutDomainProvider, useActiveSession, useHangoutDomain } from '../HangoutDomainProvider';
import type { ActiveSessionApi, VideoDockTarget } from '../../contexts/activeSession';

type Domain = ReturnType<typeof useHangoutDomain>;

let api: ActiveSessionApi;
let domain: Domain;

function Probe() {
  api = useActiveSession();
  domain = useHangoutDomain();
  return null;
}

function mount() {
  render(
    <HangoutDomainProvider>
      <Probe />
    </HangoutDomainProvider>,
  );
}

/** The gateway's answer to `call.status` — the only frame that ever puts
 *  our OWN id on the roster (user-status fan-out excludes the sender). */
function seedRoster(lobbyName: string, participantUserIds: string[], callId = 'call-1') {
  dispatch({
    type: 'call',
    action: 'active-call',
    data: { lobbyName, callId, active: true, participantUserIds },
  });
}

function target(id: string, label: string): VideoDockTarget {
  return { id, label, element: document.createElement('div') };
}

beforeEach(() => {
  handlers.length = 0;
});

describe('activeSession — phase derivation', () => {
  it('reports no session before anything opens', () => {
    mount();
    expect(api.session.phase).toBe('idle');
    expect(api.session.inCall).toBe(false);
    expect(api.session.lobbyName).toBeNull();
    expect(api.session.participantCount).toBe(0);
    expect(api.session.inRoomNotOnCall).toBe(false);
  });

  it('GATE: an opened-but-unconfirmed session is connecting, NOT inCall', () => {
    mount();
    act(() => domain.openHangout('dm:me:alice', ['alice'], ['Alice']));
    expect(api.session.phase).toBe('connecting');
    expect(api.session.inCall).toBe(false);
    expect(api.session.lobbyName).toBe('dm:me:alice');
  });

  it('flips to active once the gateway confirms us on the lobby', () => {
    mount();
    act(() => domain.openHangout('dm:me:alice', ['alice'], ['Alice']));
    seedRoster('dm:me:alice', ['me', 'alice']);
    expect(api.session.phase).toBe('active');
    expect(api.session.inCall).toBe(true);
    expect(api.session.callId).toBe('call-1');
    // Us + Alice, even though the roster only ever names Alice to us.
    expect(api.session.participantCount).toBe(2);
  });

  it('GATE: peers on the lobby do not make US active', () => {
    mount();
    act(() => domain.openHangout('dm:me:alice', ['alice'], ['Alice']));
    seedRoster('dm:me:alice', ['alice']);
    expect(api.session.inCall).toBe(false);
    expect(api.session.phase).toBe('connecting');
  });

  it('ignores a roster for a lobby we are not in', () => {
    mount();
    act(() => domain.openHangout('dm:me:alice', ['alice'], ['Alice']));
    seedRoster('room:other', ['me', 'bob']);
    expect(api.session.inCall).toBe(false);
    expect(api.session.callId).toBeNull();
    expect(api.session.participantCount).toBe(1);
  });
});

describe('activeSession — inRoomNotOnCall', () => {
  it('is true while a room member is not on the room call, and names the room', () => {
    mount();
    act(() => domain.openHangout('room:standup', [], [], false, true, 'room', 'p-1'));
    expect(api.session.roomSlug).toBe('standup');
    expect(api.session.roomName).toBe('Daily Standup');
    expect(api.session.inRoomNotOnCall).toBe(true);
    expect(api.session.inCall).toBe(false);
  });

  it('is false once the room call is actually joined', () => {
    mount();
    act(() => domain.openHangout('room:standup', [], [], false, true, 'room', 'p-1'));
    seedRoster('room:standup', ['me']);
    expect(api.session.inCall).toBe(true);
    expect(api.session.inRoomNotOnCall).toBe(false);
  });

  it('is false for a DM session — there is no room to join', () => {
    mount();
    act(() => domain.openHangout('dm:me:alice', ['alice'], ['Alice']));
    expect(api.session.roomSlug).toBeNull();
    expect(api.session.inRoomNotOnCall).toBe(false);
  });
});

describe('video dock registry', () => {
  it('registers a target and docks to it', () => {
    mount();
    act(() => { api.registerDockTarget(target('doc-gutter', 'Document gutter')); });
    expect(domain.dockTargets.map((t) => t.id)).toEqual(['doc-gutter']);

    act(() => api.dockTo('doc-gutter'));
    expect(api.activeDockId).toBe('doc-gutter');
  });

  it('GATE: unregistering the ACTIVE dock drops back to floating', () => {
    mount();
    let unregister = () => { /* */ };
    act(() => { unregister = api.registerDockTarget(target('doc-gutter', 'Document gutter')); });
    act(() => api.dockTo('doc-gutter'));

    act(() => unregister());
    expect(api.activeDockId).toBeNull();
    expect(domain.dockTargets).toEqual([]);
  });

  it('leaves a different active dock alone when one unregisters', () => {
    mount();
    let unregisterA = () => { /* */ };
    act(() => {
      unregisterA = api.registerDockTarget(target('a', 'A'));
      api.registerDockTarget(target('b', 'B'));
    });
    act(() => api.dockTo('b'));

    act(() => unregisterA());
    expect(api.activeDockId).toBe('b');
    expect(domain.dockTargets.map((t) => t.id)).toEqual(['b']);
  });

  it('GATE: re-registering the same id replaces rather than duplicates', () => {
    mount();
    act(() => { api.registerDockTarget(target('doc-gutter', 'Document gutter')); });
    act(() => { api.registerDockTarget(target('doc-gutter', 'Document gutter (remounted)')); });

    expect(domain.dockTargets).toHaveLength(1);
    expect(domain.dockTargets[0].label).toBe('Document gutter (remounted)');
  });
});

describe('call roster — our own entry (A15)', () => {
  // The overlays host the call chrome, whose onClose is the hang-up.
  function mount() {
    render(
      <HangoutDomainProvider>
        <Probe />
        <HangoutDomainOverlays />
      </HangoutDomainProvider>,
    );
  }
  it('GATE: hanging up takes us off the roster that a mid-call status answer put us on', () => {
    mount();
    act(() => domain.openHangout('dm:alice:me', ['alice'], ['Alice']));
    // The resume check's `status` answered while the call was live: it lists us.
    seedRoster('dm:alice:me', ['me', 'alice']);
    expect(domain.inCallUserCalls.get('me')?.lobbyName).toBe('dm:alice:me');
    // Alice's leave reaches us as a user-status; ours never does (sender-excluded).
    dispatch({ type: 'call', action: 'user-status', data: { userId: 'alice', inCall: false } });
    act(() => overlayOnClose!());
    // Before: `me` stayed on it — the rail kept the DM LIVE, the header "1 in call".
    expect(domain.inCallUserCalls.has('me')).toBe(false);
    expect(domain.inCallUserIds.has('me')).toBe(false);
  });

  it('leaves our entry for a lobby our session is not on alone (a call in another tab)', () => {
    mount();
    seedRoster('dm:bob:me', ['me', 'bob'], 'call-other');
    act(() => domain.openHangout('dm:alice:me', ['alice'], ['Alice']));
    act(() => overlayOnClose!());
    expect(domain.inCallUserCalls.get('me')?.lobbyName).toBe('dm:bob:me');
  });
});
