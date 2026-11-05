// Three things the chat page's transcript could do and the document's could
// not, for no reason anyone could name — found by diffing the props each
// surface hands the same <ChatPanel>.
//
//   1. a reply's quote was a dead rectangle: ChatPanel only makes it a
//      control when it is given somewhere to go, and this panel gave it
//      nothing, so pressing the quote of the message you were answering did
//      nothing at all;
//   2. there was no way to pin, so a decision reached in a long thread beside
//      a document scrolled away with everything else;
//   3. a recording card offered five actions on the chat page and four here,
//      the missing one being the only one that gets you the file.
//
// The seam, not the composites: what is asserted is that this panel hands the
// library the capability, and that the app-side half behind it does what it
// says. ChatPanel's own suite covers how each control looks.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
import type { ReactNode } from 'react';
import DocumentChatPanel from '../DocumentChatPanel';
import { openMessageActions } from '../../../test-utils/messageActions';

const h = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  send: vi.fn(),
  loadHistory: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  /** What the recording card's host says it knows about the file itself. */
  composedUrl: undefined as string | undefined,
}));

vi.mock('../../../hooks/useChat', () => ({
  useChat: () => ({
    messages: h.messages,
    send: h.send,
    loadHistory: h.loadHistory,
    editMessage: h.editMessage,
    deleteMessage: h.deleteMessage,
  }),
}));

// The composed file is fetched from platform-api by recording id. Only the
// answer matters here — whether the panel asks for it at all, and what it
// does with the URL when it has one.
vi.mock('../../../hooks/useRecordingCards', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRecordingCards: () => ({
    statusFor: () => undefined,
    detailFor: () => (h.composedUrl ? { recordingId: 'rec-1', composedUrl: h.composedUrl } : undefined),
    applyDetail: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedAttachmentSrc: () => () => null,
}));
const IDENTITY = {
  userId: 'u-ada', displayName: 'Ada', userEmail: null, idToken: 'tok', onSignOut: vi.fn(),
};
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => IDENTITY,
  useOptionalIdentity: () => IDENTITY,
}));
vi.mock('../../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFileUpload: () => ({
    upload: vi.fn(), transfers: [], cancelTransfer: vi.fn(), removeCompleted: vi.fn(),
  }),
}));
vi.mock('../../social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: (t: string) => void; disabled?: boolean }) => ({
    onSend: (m: { text: string }) => o.onSend(m.text),
    disabled: !!o.disabled,
  }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: { composerTestId?: string }) => <div data-testid={p.composerTestId ?? 'rich-chat-surface'} />,
}));
vi.mock('../../../hooks/useNavigateOptional', () => ({ useNavigateOptional: () => vi.fn() }));

// jsdom has no layout, so it implements neither of these.
const scrollIntoView = vi.fn();
let rafQueue: FrameRequestCallback[] = [];

const base = {
  sendMessage: vi.fn(),
  onMessage: vi.fn(() => () => {}),
  connectionState: 'connected' as const,
  displayName: 'Ada',
  userId: 'u-ada',
  onClose: vi.fn(),
};

/** The pin store the gateway serves over REST, recorded rather than called. */
const rest = {
  listPins: vi.fn(async () => [] as Array<Record<string, unknown>>),
  pin: vi.fn(async () => {}),
  unpin: vi.fn(async () => {}),
};

function WithGateway({ children }: { children: ReactNode }) {
  return (
    <GatewayContext.Provider value={{ rest, send: vi.fn(), onMessage: () => () => {} } as never}>
      {children}
    </GatewayContext.Provider>
  );
}

beforeEach(() => {
  h.messages = [];
  h.composedUrl = undefined;
  h.send.mockClear();
  rest.listPins.mockClear();
  rest.pin.mockClear();
  rest.unpin.mockClear();
  scrollIntoView.mockClear();
  rafQueue = [];
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

function flushFrame() {
  const queued = rafQueue;
  rafQueue = [];
  queued.forEach((cb) => cb(0));
}

/** A thread where one reply answers ANOTHER reply, which is the case that
 *  keeps its quote: a quote of the thread's own root would be the same words
 *  twice, and ChatPanel drops it. */
function siblingReplyThread() {
  h.messages = [
    { id: 'm-1', clientId: 'c-1', userId: 'u-bob', displayName: 'Bob', content: 'Which font are we shipping?', timestamp: '2026-09-16T10:00:00.000Z' },
    { id: 'm-2', clientId: 'c-2', userId: 'u-cara', displayName: 'Cara', content: 'Inter, at 15px.', timestamp: '2026-09-16T10:01:00.000Z', metadata: { replyTo: { messageId: 'm-1', author: 'Bob', text: 'Which font are we shipping?' } } },
    { id: 'm-3', clientId: 'c-3', userId: 'u-ada', displayName: 'Ada', content: 'Agreed — that settles it.', timestamp: '2026-09-16T10:02:00.000Z', metadata: { replyTo: { messageId: 'm-2', author: 'Cara', text: 'Inter, at 15px.' } } },
  ];
}

describe("a document conversation's reply quote", () => {
  it('goes to the message it quotes, and says which one you landed on', () => {
    siblingReplyThread();
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);

    // The control exists at all — this is the whole of the bug. Without
    // `onJumpToMessage` the library deliberately renders the quote as plain
    // text, because a control that goes nowhere is worse than no control.
    const jump = screen.getByTestId('quote-block-jump');
    fireEvent.click(jump);
    flushFrame();

    const target = screen.getByTestId('document-chat-thread')
      .querySelector('[data-testid="chat-message"][data-message-id="m-2"]');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(target);
    // Landing in the middle of a transcript is indistinguishable from having
    // scrolled there yourself unless the row is marked.
    expect(target?.className).toMatch(/ring-primary/);
  });

  it('searches its own transcript, not whichever one the page mounted first', () => {
    siblingReplyThread();
    render(
      <>
        <div data-testid="someone-elses-thread">
          <div data-testid="chat-message" data-message-id="m-2" />
        </div>
        <DocumentChatPanel {...base} channel="room:design" roomName="design" />
      </>,
    );

    fireEvent.click(screen.getByTestId('quote-block-jump'));
    flushFrame();

    const decoy = screen.getByTestId('someone-elses-thread').firstElementChild;
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).not.toBe(decoy);
  });
});

describe("pinning in a document's conversation", () => {
  it('pins to the same channel store the chat page reads', async () => {
    h.messages = [
      { id: 'm-1', clientId: 'c-1', userId: 'u-bob', displayName: 'Bob', content: 'We ship Thursday.', timestamp: '2026-09-16T10:00:00.000Z' },
    ];
    render(
      <WithGateway>
        <DocumentChatPanel {...base} channel="room:design" roomName="design" />
      </WithGateway>,
    );

    await waitFor(() => expect(rest.listPins).toHaveBeenCalledWith('room:design'));
    openMessageActions();
    fireEvent.click(screen.getByTestId('message-actions-pin'));

    await waitFor(() => expect(rest.pin).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'room:design', messageId: 'm-1', text: 'We ship Thursday.', author: 'Bob',
    })));
  });

  it('still renders where there is no gateway to ask', () => {
    // The panel mounts in bare subtrees — a preview, its own suite — and the
    // library's pin hook throws without GatewayContext. A thread you cannot
    // pin in beats no thread at all.
    h.messages = [
      { id: 'm-1', clientId: 'c-1', userId: 'u-bob', displayName: 'Bob', content: 'We ship Thursday.', timestamp: '2026-09-16T10:00:00.000Z' },
    ];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" />);
    expect(screen.getByTestId('document-chat-thread')).toBeTruthy();
    openMessageActions();
    expect(screen.queryByTestId('message-actions-pin')).toBeNull();
  });
});

describe('a recording card in a document conversation', () => {
  const recordingMessage = {
    id: 'm-rec', clientId: 'c-1', userId: 'u-bob', displayName: 'Bob', content: 'Design sync', timestamp: '2026-09-16T10:00:00.000Z',
    metadata: { kind: 'recording', recordingId: 'rec-1', title: 'Design sync', stage: 'ready' },
  };

  it('offers the file, not just the page about it', () => {
    h.composedUrl = 'https://cdn.example/rec-1.mp4';
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    h.messages = [recordingMessage];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" idToken="tok" />);

    // The card's ⋯ — the menu panel only exists once it is opened.
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByTestId('recording-activity-card-menu-download'));

    expect(open).toHaveBeenCalledWith('https://cdn.example/rec-1.mp4', '_blank', 'noopener');
  });

  it('does not open a blank tab for a recording that has not composed yet', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    h.messages = [recordingMessage];
    render(<DocumentChatPanel {...base} channel="room:design" roomName="design" idToken="tok" />);

    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByTestId('recording-activity-card-menu-download'));

    expect(open).not.toHaveBeenCalled();
  });
});
