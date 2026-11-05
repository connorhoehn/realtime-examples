// Pins the WIRING of "the room's conversation, inside the document".
//
// The chat hook and the panel composite both have their own suites; what is
// guarded here is the seam between them, where a chat surface can still be
// wrong on top of two correct halves:
//
//   1. a document with no room renders a live composer that posts into '' —
//      accepted by the UI, sent nowhere, no error anywhere;
//   2. the panel joins a channel the page never resolved (or joins one at all
//      on a document that has no room);
//   3. typing a message reaches the composite but never the transport.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import DocumentChatPanel from '../DocumentChatPanel';
import { openMessageActions } from '../../../test-utils/messageActions';
import type { GatewayMessage } from '../../../types/gateway';

// ---------------------------------------------------------------------------
// The chat adapter — recorded, not exercised. Its own suite covers the wire
// protocol; here we only care WHICH channel it was pointed at and whether the
// composer's text reached `send`.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  send: vi.fn(),
  loadHistory: vi.fn(),
  messages: [] as Array<Record<string, unknown>>,
  /** What the run-status hook reports per run; the library's own suite covers how it gets there. */
  runStatus: {} as Record<string, unknown>,
}));

// The card's status comes from realtime-modules' usePipelineRunStatus through
// the app's adapter; here it is set directly so the card can be put into the
// "suggested, awaiting review" state without a socket.
vi.mock('@connorhoehn/realtime-modules/client/pipelines', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineRunStatus: () => (runId: string) => h.runStatus[runId],
}));

vi.mock('../../../hooks/useChat', () => ({
  useChat: (opts: Record<string, unknown>) => {
    h.calls.push(opts);
    return { messages: h.messages, send: h.send, loadHistory: h.loadHistory };
  },
}));

// Reaches for the gateway context for a bearer; irrelevant to this seam.
vi.mock('../../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedAttachmentSrc: () => () => null,
}));

// The composer inside the panel (useConversationComposer) wants the signed-in identity,
// the people directory for @mentions and the upload transport. None of them
// are what these tests are about.
const IDENTITY = {
  userId: 'u-ada', displayName: 'Ada', userEmail: null, idToken: 'tok', onSignOut: vi.fn(),
};
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => IDENTITY,
  // The panel reacts AS the auth subject, and reads it optionally so it still
  // renders in a tree with no IdentityProvider.
  useOptionalIdentity: () => IDENTITY,
}));
vi.mock('../../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [],
}));
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFileUpload: () => ({
    upload: vi.fn(), transfers: [], cancelTransfer: vi.fn(), removeCompleted: vi.fn(),
  }),
}));

// The composer is a Tiptap surface (ContextComposer) — a contenteditable, not
// an <input>. Its own behaviour is the surface's business; what THIS panel is
// responsible for is the contract it hands the surface: the send seam and
// whether it is disabled. The stub exposes exactly that.
vi.mock('../../social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: (t: string) => void; disabled?: boolean }) => ({
    onSend: (m: { text: string }) => o.onSend(m.text),
    disabled: !!o.disabled,
  }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: {
    onSend: (m: { text: string }) => void;
    disabled?: boolean;
    composerTestId?: string;
    modes?: readonly string[];
    reply?: { quote: string; onDismiss?: () => void } | null;
  }) => (
    <div data-testid={p.composerTestId ?? 'rich-chat-surface'} data-disabled={p.disabled ? 'true' : 'false'} data-modes={(p.modes ?? []).join(',')}>
      {p.reply && (
        <div data-testid="quote-block">
          {p.reply.quote}
          <button type="button" data-testid="quote-block-dismiss" onClick={p.reply.onDismiss}>Dismiss</button>
        </div>
      )}
      <input data-testid="composer-stub-input" disabled={p.disabled} />
      <button type="button" data-testid="composer-stub-send" onClick={(e) => p.onSend({ text: (e.currentTarget.previousSibling as HTMLInputElement).value })}>Send</button>
    </div>
  ),
}));

// Opening a document or a run from the thread is in-app navigation.
const navigateSpy = vi.fn();
vi.mock('../../../hooks/useNavigateOptional', () => ({
  useNavigateOptional: () => navigateSpy,
}));

const base = {
  sendMessage: vi.fn(),
  onMessage: vi.fn(() => () => {}),
  connectionState: 'connected' as const,
  displayName: 'Ada',
  userId: 'u-ada',
  onClose: vi.fn(),
};

beforeEach(() => {
  h.calls.length = 0;
  h.messages = [];
  h.runStatus = {};
  h.send.mockClear();
  h.loadHistory.mockClear();
});
afterEach(cleanup);

describe('DocumentChatPanel', () => {
  it('gives a document card in the thread a way in', () => {
    // The card renders its Open button only when the panel hands the composite
    // a way to open something, and this panel handed it nothing — so a page
    // shared into this very conversation appeared as a picture of a document
    // with no way to reach it, while the identical card in MessagesPage had
    // the button. Verified in the browser before this test existed.
    navigateSpy.mockClear();

    h.messages = [{
      id: 'm-1',
      clientId: 'c-1',
      displayName: 'Bob',
      content: '\u{1F4C4} Q3 Launch Plan\nhttp://localhost/documents/doc-9',
      timestamp: '',
      metadata: { share: { kind: 'document', id: 'doc-9', title: 'Q3 Launch Plan', url: '/documents/doc-9' } },
    }];

    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);

    const card = screen.getByTestId('document-activity-card');
    expect(card.getAttribute('data-document-id')).toBe('doc-9');
    // The card's own Open, not the header's "Open in Chat".
    fireEvent.click(screen.getByTestId('document-activity-card-open'));
    // In-app: the document opens in the SPA, the same way the Messages page
    // opens one — no full page load, the socket and the thread survive.
    expect(navigateSpy).toHaveBeenCalledWith('/documents/doc-9');
  });

  it('stays quiet about the home room when the page passes no notice', () => {
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);
    expect(screen.queryByTestId('document-chat-home-room')).toBeNull();
  });

  it('shows the home-room notice the page composed', () => {
    render(
      <DocumentChatPanel
        {...base}
        channel="room:design"
        roomName="design"
        homeRoomNotice="This page's conversation lives in #design, not the #standup you opened it from."
      />,
    );
    expect(screen.getByTestId('document-chat-home-room').textContent)
      .toContain('#design');
  });

  it('offers the ways to get a conversation when the page hands them over', () => {
    const onStart = vi.fn();
    render(
      <DocumentChatPanel
        {...base}
        channel={null}
        roomName={null}
        start={{ onStart, rooms: [{ id: 'room:design', label: '#design' }], onAddToRoom: vi.fn(), people: [], onShareWith: vi.fn() }}
      />,
    );
    expect(screen.getByTestId('document-chat-no-room')).toBeInTheDocument();
    expect(screen.queryByTestId('document-chat-thread')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Start a conversation/ }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Add to a room/ })).toBeInTheDocument();
  });

  it('says so — and offers nothing — when the document has no room', () => {
    render(<DocumentChatPanel {...base} channel={null} roomName={null} />);

    expect(screen.getByTestId('document-chat-no-room')).toBeTruthy();
    expect(screen.queryByTestId('document-chat-thread')).toBeNull();
    // The composer is the part that matters: an empty thread with a live
    // input accepts a message and posts it into no channel at all.
    expect(screen.queryByPlaceholderText('Type a message...')).toBeNull();
    // And nothing joined anything.
    expect(h.calls).toHaveLength(0);
  });

  it('points the chat hook at the channel the page resolved', () => {
    render(
      <DocumentChatPanel {...base} channel="room:design" roomName="design" />,
    );

    expect(screen.getByTestId('document-chat-thread')).toBeTruthy();
    // The LAST call, not the only one: the panel legitimately re-renders (the
    // reactions hook settles its subscription on mount), and counting renders
    // was never what this test was about — where the hook points is.
    expect(h.calls.length).toBeGreaterThan(0);
    const last = h.calls[h.calls.length - 1];
    expect(last.currentChannel).toBe('room:design');
    expect(last.displayName).toBe('Ada');
    // The room names the panel, so the reader can see WHERE what they type
    // is going to land.
    expect(screen.getByText('#design')).toBeTruthy();
  });

  it('renders the room’s messages and sends what is typed', () => {
    h.messages = [
      {
        id: 'm1',
        clientId: 'c-bob',
        userId: 'u-bob',
        content: 'does the canvas ship this week?',
        timestamp: new Date().toISOString(),
        displayName: 'Bob',
      },
    ];

    render(
      <DocumentChatPanel {...base} channel="room:design" roomName="design" />,
    );

    expect(screen.getByText('does the canvas ship this week?')).toBeTruthy();

    const input = screen.getByTestId('composer-stub-input');
    fireEvent.change(input, { target: { value: 'thursday' } });
    fireEvent.click(screen.getByTestId('composer-stub-send'));

    expect(h.send).toHaveBeenCalledWith('thursday', undefined);
  });

  it('turns "/doc …" into a run against THIS document, posted as the run\'s card', async () => {
    // Through the command registry: the panel presents the page it sits
    // inside as the open document, so the app's `/doc` targets it with no
    // panel-specific interception.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      runId: 'r-9', pipelineId: 'document-agent-edit',
      card: { kind: 'agent-run', command: '/doc', instruction: 'tighten the intro', runId: 'r-9', pipelineId: 'document-agent-edit', documentId: 'doc-7', agent: { userId: 'agent:haiku', displayName: 'Haiku' } },
    }), { status: 202 }));

    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" documentId="doc-7" idToken="tok" />);
    const input = screen.getByTestId('composer-stub-input');
    fireEvent.change(input, { target: { value: '/doc tighten the intro' } });
    fireEvent.click(screen.getByTestId('composer-stub-send'));

    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/chat\/commands\/doc\/run$/);
    expect(JSON.parse(String(init.body))).toMatchObject({ channel: 'room:design', text: 'tighten the intro', documentId: 'doc-7', requestedByName: 'Ada' });
    expect(h.send).toHaveBeenCalledWith('/doc tighten the intro', expect.objectContaining({
      kind: 'agent-run', runId: 'r-9', pipelineId: 'document-agent-edit', documentId: 'doc-7', instruction: 'tighten the intro', agentName: 'Haiku',
    }));
    fetchMock.mockRestore();
  });

  it('does not post "/doc …" into a room when the page is not attached to a document', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" idToken="tok" />);
    fireEvent.change(screen.getByTestId('composer-stub-input'), { target: { value: '/doc anything' } });
    fireEvent.click(screen.getByTestId('composer-stub-send'));
    await act(async () => { await Promise.resolve(); });
    // Out of scope: the registry refuses it (a toast, where there is a
    // provider) and neither the room nor platform-api hears about it.
    expect(h.send).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  // A run that SUGGESTED its edit: the card says how many changes and offers
  // Accept / Reject; the decision goes to the run's review route with the
  // document the suggestions live in and server-side apply asked for. Once
  // the review lands the card names the reviewer and the buttons are gone.
  it('reviews a suggested edit from the card: "N changes suggested" → Accept → the review route, then "Rejected by Grace"', async () => {
    h.messages = [{
      id: 'm-run', clientId: 'c-2', displayName: 'Ada', content: '/doc tighten the intro', timestamp: '',
      metadata: { kind: 'agent-run', command: '/doc', instruction: 'tighten the intro', runId: 'r-9', pipelineId: 'document-agent-edit', documentId: 'doc-7', agentName: 'Haiku' },
    }];
    h.runStatus = { 'r-9': { phase: 'completed', suggestion: { key: 'agent:haiku@r-9', documentId: 'doc-7', applied: 3 } } };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      runId: 'r-9', pipelineId: 'document-agent-edit', review: { decision: 'accept', by: 'u-ada', byName: 'Ada', at: 't', suggestionKey: 'agent:haiku@r-9', documentId: 'doc-7' },
    }), { status: 200 }));

    const view = render(<DocumentChatPanel {...base} channel="room:design" roomName="design" documentId="doc-7" idToken="tok" />);
    expect(screen.getByTestId('agent-run-card-detail')).toHaveTextContent('3 changes suggested');
    fireEvent.click(screen.getByTestId('agent-run-card-accept'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/pipelines\/document-agent-edit\/runs\/r-9\/review$/);
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'accept', suggestionKey: 'agent:haiku@r-9', documentId: 'doc-7', byName: 'Ada', applyServerSide: true });

    // The reviewed frame settles the card: the status now carries the review.
    h.runStatus = { 'r-9': { phase: 'completed', suggestion: { key: 'agent:haiku@r-9', documentId: 'doc-7', applied: 3 }, review: { decision: 'reject', by: 'u-grace', byName: 'Grace', at: 't' } } };
    view.rerender(<DocumentChatPanel {...base} channel="room:design" roomName="design" documentId="doc-7" idToken="tok" />);
    expect(screen.getByTestId('agent-run-card-detail')).toHaveTextContent(/rejected by grace/i);
    expect(screen.queryByTestId('agent-run-card-accept')).toBeNull();
    fetchMock.mockRestore();
  });

  it('disables the composer rather than hiding it when the socket is down', () => {
    render(
      <DocumentChatPanel
        {...base}
        connectionState={'reconnecting' as never}
        channel="room:design"
        roomName="design"
      />,
    );

    // Present and disabled — a composer that vanished would read as the room
    // having gone away. The surface owns the "why" copy; the panel owns the flag.
    expect(screen.getByTestId('document-chat-composer').getAttribute('data-disabled')).toBe('true');
    // One mode: ContextComposer renders it as a static label
    // (`document-chat-composer-mode-pill`, data-single-mode), not a menu.
    expect(screen.getByTestId('document-chat-composer').getAttribute('data-modes')).toBe('chat');
  });

  it('says what this conversation is for when it has not started yet', () => {
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);
    expect(screen.getByTestId('document-chat-intro')).toBeTruthy();
  });

  it('drops the intro once the room has a message', () => {
    h.messages = [{
      id: 'm1', clientId: 'c-bob', userId: 'u-bob', content: 'hey', timestamp: new Date().toISOString(), displayName: 'Bob',
    }];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);
    expect(screen.queryByTestId('document-chat-intro')).toBeNull();
  });

  it('quotes the message Reply was clicked on, and clears the quote once sent', () => {
    h.messages = [{
      id: 'm1', clientId: 'c-bob', userId: 'u-bob', content: 'does the canvas ship this week?', timestamp: new Date().toISOString(), displayName: 'Bob',
    }];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);

    openMessageActions();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(screen.getByTestId('quote-block')).toHaveTextContent('does the canvas ship this week?');

    fireEvent.change(screen.getByTestId('composer-stub-input'), { target: { value: 'thursday' } });
    fireEvent.click(screen.getByTestId('composer-stub-send'));

    // The quote rides `metadata.replyTo` and DdbChatStore replays it verbatim
    // — no second store to reconcile with history or a reload.
    expect(h.send).toHaveBeenCalledWith('thursday', {
      replyTo: { messageId: 'm1', author: 'Bob', text: 'does the canvas ship this week?', timestamp: h.messages[0].timestamp },
    });
    // Sent — the quote is answered, so it disappears rather than sticking
    // around to be attached to whatever is typed next.
    expect(screen.queryByTestId('quote-block')).toBeNull();
  });

  it('drops a pending quote when it is dismissed instead of sent', () => {
    h.messages = [{
      id: 'm1', clientId: 'c-bob', userId: 'u-bob', content: 'hey', timestamp: new Date().toISOString(), displayName: 'Bob',
    }];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);

    openMessageActions();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(screen.getByTestId('quote-block')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quote-block-dismiss'));
    expect(screen.queryByTestId('quote-block')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Docked vs floating
// ---------------------------------------------------------------------------
//
// Floating, this panel is `position: fixed` at z-60 down the right edge, and
// it was measured covering the document header's own buttons — including the
// Chat button that opened it. A canvas has a margin column beside the page and
// the layout reflows around what is put there, so on a canvas the conversation
// belongs IN that column: next to the text it is about, and closing it gives
// the page its width back. Legacy section documents have no margin, so they
// keep the float. Same split MyMentionsPanel makes.

describe('DocumentChatPanel placement', () => {
  const base = {
    channel: null,
    roomName: null,
    sendMessage: () => {},
    onMessage: () => () => {},
    connectionState: 'connected' as const,
    displayName: 'Ada',
    onClose: () => {},
  };

  it('docked renders into the column with no floating wrapper', () => {
    render(<DocumentChatPanel {...base} docked />);
    const docked = screen.getByTestId('document-chat-docked');
    expect(docked).toBeInTheDocument();
    // A fixed ancestor is exactly what docking removes.
    expect(docked.closest('.fixed')).toBeNull();
    // Bounded height, so a long thread scrolls inside the margin instead of
    // growing the column without limit.
    expect(docked.className).toContain('overflow-hidden');
  });

  it('floating keeps the panel wrapper and no docked container', () => {
    render(<DocumentChatPanel {...base} />);
    expect(screen.queryByTestId('document-chat-docked')).toBeNull();
  });

  it('says the same thing about a room-less page either way', () => {
    const { unmount } = render(<DocumentChatPanel {...base} docked />);
    expect(screen.getByTestId('document-chat-no-room')).toBeInTheDocument();
    unmount();
    render(<DocumentChatPanel {...base} />);
    expect(screen.getByTestId('document-chat-no-room')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// A room that cannot be OPENED
// ---------------------------------------------------------------------------
//
// Having no conversation is a fact about the document; having one the gateway
// refuses to let this connection into is a failure. The panel used to render
// them identically to nobody — it branched only on whether a channel STRING
// existed, so a rejected join produced an empty thread with a live composer,
// and every message typed into it was accepted by the UI and dropped by the
// gateway.

/** A socket the test drives: one subscriber list, frames pushed by hand. */
function makeSocket() {
  const handlers: Array<(msg: GatewayMessage) => void> = [];
  return {
    sent: [] as Array<Record<string, unknown>>,
    sendMessage(msg: Record<string, unknown>) { this.sent.push(msg); },
    onMessage: (handler: (msg: GatewayMessage) => void) => {
      handlers.push(handler);
      return () => { handlers.splice(handlers.indexOf(handler), 1); };
    },
    deliver(msg: GatewayMessage) {
      act(() => { handlers.slice().forEach((h) => h(msg)); });
    },
  };
}

describe('DocumentChatPanel when the room cannot be opened', () => {
  it('shows the thread while the join is still in the air', () => {
    const socket = makeSocket();
    render(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );
    // Nothing has failed yet, so nothing claims it has.
    expect(screen.getByTestId('document-chat-thread')).toBeTruthy();
    expect(screen.queryByTestId('document-chat-unreachable')).toBeNull();
  });

  it('replaces the thread — composer and all — when the join is refused', () => {
    const socket = makeSocket();
    render(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );

    socket.deliver({
      type: 'error',
      service: 'chat',
      error: { code: 'AUTHZ_CHANNEL_DENIED', message: 'Not allowed', timestamp: '' },
    });

    expect(screen.getByTestId('document-chat-unreachable')).toBeTruthy();
    // The composer is the part that matters: it would accept text the gateway
    // then drops, with nothing anywhere saying so.
    expect(screen.queryByPlaceholderText('Type a message...')).toBeNull();
    // And the reason is the gateway's own, not a guess.
    expect(screen.getByText(/Not allowed/)).toBeTruthy();
    // Still names the room, so the reader knows WHICH conversation failed.
    expect(screen.getByText('#design')).toBeTruthy();
  });

  it('retries by re-joining, which is idempotent on the gateway', () => {
    const socket = makeSocket();
    render(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );
    socket.deliver({
      type: 'error',
      service: 'chat',
      error: { code: 'CHAT_JOIN_FAILED', message: 'nope', timestamp: '' },
    });

    fireEvent.click(screen.getByTestId('document-chat-retry'));
    expect(socket.sent).toContainEqual({ service: 'chat', action: 'join', channel: 'room:design' });

    // And a successful ack puts the thread back.
    socket.deliver({ type: 'chat', action: 'joined', channel: 'room:design' });
    expect(screen.getByTestId('document-chat-thread')).toBeTruthy();
  });

  it('does not blame itself for a chat error that is not its join', () => {
    // Chat errors arrive out of band with no channel on them. A share that
    // failed, or a system notice the gateway rejected, must not paint this
    // panel as broken — it is joined and working.
    const socket = makeSocket();
    render(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );
    socket.deliver({ type: 'chat', action: 'joined', channel: 'room:design' });
    socket.deliver({
      type: 'error',
      service: 'chat',
      error: { code: 'CHAT_MESSAGE_TOO_LONG', message: 'too long', timestamp: '' },
    });

    expect(screen.queryByTestId('document-chat-unreachable')).toBeNull();
    expect(screen.getByTestId('document-chat-thread')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// "Load earlier messages" and what has actually been seen
// ---------------------------------------------------------------------------
//
// The button used to be derived from `messages.length >= historyLimit`, which
// counts LIVE arrivals as if they were history. This document posts its own
// system notices into the same room — a mention, a comment, a lifecycle change
// — so a fully-loaded 15-message thread grew past the join limit on its own
// and offered earlier messages that do not exist.

const olderThan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));

describe('DocumentChatPanel history paging', () => {
  const mount = (socket: ReturnType<typeof makeSocket>) =>
    render(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );

  it('retires the button once the gateway has given us the whole thread', () => {
    const socket = makeSocket();
    // A full join page, so the button is offered.
    h.messages = olderThan(20).map((m) => ({
      ...m, clientId: 'c', content: 'x', timestamp: new Date().toISOString(),
    }));
    mount(socket);
    socket.deliver({ type: 'chat', action: 'joined', channel: 'room:design' });
    socket.deliver({ type: 'chat', action: 'history', channel: 'room:design', messages: olderThan(20) });

    const button = screen.getByText('Load earlier messages');
    fireEvent.click(button);
    expect(h.loadHistory).toHaveBeenCalledWith(70);

    // The gateway answers with everything it has: fewer than the 70 asked
    // for, so this IS the start of the thread, and the answer is also the
    // receipt that clears the pending state. The old code inferred both from
    // `messages.length`, which a reply that adds nothing does not change.
    socket.deliver({ type: 'chat', action: 'history', channel: 'room:design', messages: olderThan(20) });
    expect(screen.queryByTestId('chat-panel-load-more')).toBeNull();
  });

  it('does not re-offer earlier messages because live ones arrived', () => {
    const socket = makeSocket();
    // A short thread, entirely on screen.
    h.messages = olderThan(15).map((m) => ({
      ...m, clientId: 'c', content: 'x', timestamp: new Date().toISOString(),
    }));
    const view = mount(socket);
    socket.deliver({ type: 'chat', action: 'joined', channel: 'room:design' });
    socket.deliver({ type: 'chat', action: 'history', channel: 'room:design', messages: olderThan(15) });
    expect(screen.queryByText('Load earlier messages')).toBeNull();

    // Now this document posts six system notices into the room. The count
    // crosses the join limit; the history behind it has not changed at all.
    h.messages = olderThan(21).map((m) => ({
      ...m, clientId: 'c', content: 'x', timestamp: new Date().toISOString(),
    }));
    view.rerender(
      <DocumentChatPanel
        {...base}
        sendMessage={socket.sendMessage.bind(socket)}
        onMessage={socket.onMessage}
        channel="room:design"
        roomName="design"
      />,
    );
    expect(screen.queryByText('Load earlier messages')).toBeNull();
  });

  it('re-opens paging after a re-join, which cuts the server view back', () => {
    const socket = makeSocket();
    h.messages = olderThan(15).map((m) => ({
      ...m, clientId: 'c', content: 'x', timestamp: new Date().toISOString(),
    }));
    mount(socket);
    socket.deliver({ type: 'chat', action: 'history', channel: 'room:design', messages: olderThan(15) });
    expect(screen.queryByText('Load earlier messages')).toBeNull();

    // A reconnect (or the notices hook, with this panel closed) re-joins, and
    // the gateway re-pushes the last twenty. "At the start" was true of the
    // old view, not this one.
    h.messages = olderThan(20).map((m) => ({
      ...m, clientId: 'c', content: 'x', timestamp: new Date().toISOString(),
    }));
    socket.deliver({ type: 'chat', action: 'joined', channel: 'room:design' });
    socket.deliver({ type: 'chat', action: 'history', channel: 'room:design', messages: olderThan(20) });
    expect(screen.getByText('Load earlier messages')).toBeTruthy();
  });
});
