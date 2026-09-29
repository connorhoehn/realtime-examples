// frontend/src/contexts/activeSession.ts
//
// "What session am I in, right now, anywhere in the app?"
//
// This type is the coordination point for contextual video. Every page that
// wants to behave differently while you are in a room or on a call reads this
// one shape, so the answer cannot disagree between the document page, the
// rooms list and the header.
//
// ## Why this exists
//
// `DocumentEditorPage` held `showVideoCall` as a LOCAL boolean. It had no way
// to know you were already in a room, so its Call button rendered inactive
// while a call was running three feet away in the overlay — the button was
// not broken, it was uninformed. `HangoutDomainProvider` already owns the
// call domain globally; what was missing was a selector a page could read.
//
// ## Deliberately a SELECTOR, not new state
//
// The call's real state lives in the hangout machine. Duplicating it here
// would create two answers to one question, and the stale one always wins an
// argument with a user. Everything below is derived.

/** The call lifecycle, mirrored from `useHangoutMachine`'s HangoutPhase. */
export type ActiveSessionPhase =
  | 'idle'
  | 'creating'
  | 'joining'
  | 'connecting'
  | 'active'
  | 'ended';

export interface ActiveSession {
  /**
   * True only at `phase === 'active'`. Distinct from "the overlay is open" —
   * a page showing a Call control as ACTIVE while the call is still
   * negotiating is lying, and the user clicks it again and drops the call.
   */
  inCall: boolean;
  phase: ActiveSessionPhase;
  /**
   * The SFU lobby. Two clients are in the SAME call when their lobbyName
   * matches; `findOrCreate` keys on it.
   */
  lobbyName: string | null;
  /** The room this session belongs to, when it came from one. */
  roomSlug: string | null;
  roomName: string | null;
  callId: string | null;
  /** How many people are on the call, for a "2 in call" affordance. */
  participantCount: number;
  /**
   * True when the user is a member of a room but NOT currently on its call.
   * This is the state that should read "Join" rather than "Call" — the
   * distinction the document page could not previously make.
   */
  inRoomNotOnCall: boolean;
  /**
   * The call dropped (the SFU went away, the transport could not recover)
   * and its window is still open offering Rejoin. `phase` reads `ended` —
   * nothing is live, nobody should be told "Call in progress" — but the
   * surface that hosted the call keeps it, so the Lost-the-call banner and
   * its Rejoin stay where the person was looking.
   */
  dropped?: boolean;
}

/** No session: the honest zero value, so consumers never branch on null. */
export const NO_ACTIVE_SESSION: ActiveSession = {
  inCall: false,
  phase: 'idle',
  lobbyName: null,
  roomSlug: null,
  roomName: null,
  callId: null,
  participantCount: 0,
  inRoomNotOnCall: false,
};

/**
 * Where a page has offered to host the call video.
 *
 * A page REGISTERS a dock target ("there is a gutter here that can hold the
 * call"); the call widget decides whether to use it. Registration is not the
 * same as docking — a page that always yanked the video into itself on mount
 * would steal it from wherever the user had put it.
 */
export interface VideoDockTarget {
  /** Stable id, so re-registering the same surface does not duplicate it. */
  id: string;
  /** Shown in the widget's "move to…" affordance. */
  label: string;
  /** The element the video should be portaled into. */
  element: HTMLElement | null;
  /**
   * How the call should draw itself once it is here. `panel` (default) is
   * the embedded panel — stage, spotlight, filmstrip — for a column that
   * holds the call. `row` is every participant side by side in one strip,
   * for a surface the call only visits: a document's bottom edge. `shelf`
   * is the mockup-02 in-call dock (UI `CallDock`) — a header row of
   * controls over a row of tiles — pinned above a conversation's composer.
   */
  layout?: 'panel' | 'row' | 'shelf';
  /**
   * What the dock chrome calls the call (`#general`, `Alice Chen`, `Alice,
   * Bob and Carol`) — the page knows the conversation's name, the overlay
   * does not. Absent → the overlay's own label (room slug or ringing label).
   */
  title?: string;
  /**
   * Shelf only: where the call's side panel (Chat / People / Effects /
   * Devices / Captions) goes while the call is docked here, and the page's
   * record of which tab is open. The page hosts it in its own right-hand
   * pane so the shelf stays put when it opens; the overlay portals
   * `CallSidePanel` into `element` and routes every tab change through
   * `onTabChange`, following `activeTab` back.
   */
  sidePanel?: VideoDockSidePanel;
}

/** See VideoDockTarget.sidePanel. */
export interface VideoDockSidePanel {
  element: HTMLElement | null;
  activeTab: string | null;
  onTabChange: (tab: string | null) => void;
}

/** What a page contributes to, and reads from, the session. */
export interface ActiveSessionApi {
  session: ActiveSession;
  /**
   * Offers a surface as a home for the call video. Returns an unregister
   * function; a page MUST call it on unmount or the widget will try to
   * portal into a detached node.
   */
  registerDockTarget: (target: VideoDockTarget) => () => void;
  /** The dock currently in use, or null when the video is floating. */
  activeDockId: string | null;
  /** Moves the video into a registered dock, or back to floating with null. */
  dockTo: (id: string | null) => void;
  /**
   * True while the reader is dragging the call widget. A dock shows a ghost
   * of itself for exactly this long — the places the call could land appear
   * when the reader starts moving it and vanish when they let go.
   */
  dockDragging: boolean;
}
