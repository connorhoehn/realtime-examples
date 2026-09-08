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
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import DocumentChatPanel from '../DocumentChatPanel';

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
  h.send.mockClear();
  h.loadHistory.mockClear();
});
afterEach(cleanup);

describe('DocumentChatPanel', () => {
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
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].currentChannel).toBe('room:design');
    expect(h.calls[0].displayName).toBe('Ada');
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

    const input = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(input, { target: { value: 'thursday' } });
    fireEvent.click(screen.getByText('Send'));

    expect(h.send).toHaveBeenCalledWith('thursday');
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

    // Present, disabled, and saying why — a composer that vanished would read
    // as the room having gone away.
    const input = screen.getByPlaceholderText('Not connected') as HTMLInputElement;
    expect(input.disabled).toBe(true);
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
