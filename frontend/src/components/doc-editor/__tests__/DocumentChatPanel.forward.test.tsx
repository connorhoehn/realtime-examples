// Forwarding out of the document's conversation.
//
// The library's suite pins WHICH messages offer Forward and this app's
// `MessagesPage.forward.test.tsx` pins what gets posted. What is guarded here
// is the seam in between, which is this panel's alone: the thread's Forward
// hands a message to a destination picker that knows where this editor's
// conversation is, and the pick reaches the socket the panel was handed.
//
// ChatPanel is stubbed down to its `onForwardMessage` seam. Driving the real
// composite would test the library's gate a second time, in the one place
// that cannot see it until ui-components ships the prop. The stub does render
// one real BUTTON, though: the picker is a popover anchored to the element the
// action bar hands back, so a stub that called the handler out of thin air
// left it with nothing to point at and it rendered nothing at all.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DocumentChatPanel from '../DocumentChatPanel';
import type { GatewayMessage } from '../../../types/gateway';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  loadHistory: vi.fn(),
  messages: [] as Array<Record<string, unknown>>,
  /** The panel's own `onForwardMessage`, captured off the stubbed ChatPanel. */
  forward: null as null | ((m: Record<string, unknown>, trigger: HTMLElement) => void),
  /** What the stub's Forward button hands over when it is clicked. */
  pending: null as null | Record<string, unknown>,
}));

// The thread composite, cut down to the one prop this test is about.
vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ChatPanel: (p: { onForwardMessage?: (m: Record<string, unknown>, trigger: HTMLElement) => void; composer?: unknown }) => {
      h.forward = p.onForwardMessage ?? null;
      return (
        <div data-testid="chat-panel-stub">
          <button
            type="button"
            data-testid="stub-forward"
            onClick={(e) => p.onForwardMessage?.(h.pending ?? {}, e.currentTarget)}
          />
        </div>
      );
    },
  };
});

vi.mock('../../../hooks/useChat', () => ({
  useChat: () => ({ messages: h.messages, send: h.send, loadHistory: h.loadHistory }),
}));

// The destination list. Its fetch has its own hook; here only the shape
// matters — one channel and one person, which is the split the picker groups.
vi.mock('../../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({
    conversations: [
      { channel: 'room:platform', peers: [], lastMessageAt: '2026-09-05T08:00:00Z', lastMessagePreview: 'hi', lastMessageUserId: null },
      { channel: 'chat:dm:u-ada:u-grace', peers: ['u-ada', 'u-grace'], lastMessageAt: '2026-09-05T09:00:00Z', lastMessagePreview: 'hey', lastMessageUserId: null },
    ],
    patchConversation: vi.fn(),
    loading: false,
    error: null,
    refresh: vi.fn(),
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
vi.mock('../../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'u-grace', displayName: 'Grace Hopper' }],
}));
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
  ContextComposer: () => <div data-testid="rich-chat-surface" />,
}));
vi.mock('../../../hooks/useNavigateOptional', () => ({
  useNavigateOptional: () => vi.fn(),
}));

function socket() {
  const handlers: Array<(m: GatewayMessage) => void> = [];
  return {
    sendMessage: vi.fn(),
    onMessage: (fn: (m: GatewayMessage) => void) => {
      handlers.push(fn);
      return () => { handlers.splice(handlers.indexOf(fn), 1); };
    },
    emit: (m: Record<string, unknown>) => act(() => {
      for (const fn of [...handlers]) fn(m as unknown as GatewayMessage);
    }),
  };
}

const ORIGINAL = {
  id: 'm-orig',
  clientId: 'c1',
  userId: 'u-hank',
  content: 'the upload path is live',
  displayName: 'Hank Anderson',
  timestamp: '2026-09-05T07:48:00Z',
};

let wire: ReturnType<typeof socket>;

function renderPanel() {
  wire = socket();
  const view = render(
    <DocumentChatPanel
      channel="room:design"
      roomName="design"
      sendMessage={wire.sendMessage}
      onMessage={wire.onMessage}
      connectionState="connected"
      displayName="Ada"
      userId="u-ada"
      idToken="tok"
      onClose={vi.fn()}
    />,
  );
  // Settle the panel's OWN join. It claims an unattributed chat error as its
  // join failure while that join is still in the air (chat errors carry no
  // channel), and a forward refusal arriving in that window would be read as
  // "this conversation could not be opened" — which is the panel's documented
  // narrow claim, and is unreachable in the product because you cannot see a
  // message to forward before the thread has joined.
  void wire.emit({ type: 'chat', action: 'joined', channel: 'room:design' });
  return view;
}

/** The gesture the product actually makes: press Forward on a message. */
function openPicker(message: Record<string, unknown> = ORIGINAL) {
  h.pending = message;
  fireEvent.click(screen.getByTestId('stub-forward'));
}

beforeEach(() => {
  h.messages = [];
  h.forward = null;
  h.pending = null;
  h.send.mockClear();
});
afterEach(cleanup);

describe('forwarding from the document conversation', () => {
  it('offers the thread a way to forward', () => {
    renderPanel();
    expect(h.forward).toBeTypeOf('function');
  });

  // Nothing is fetched and no dialog exists until a message is actually
  // waiting for a destination — the editor should not poll the chat index all
  // day to fill a list nobody is looking at.
  it('has no picker open until a message is picked', () => {
    renderPanel();
    expect(screen.queryByTestId('document-forward-message')).toBeNull();
  });

  it('opens on the conversations this person is in, minus this one', () => {
    renderPanel();
    openPicker();
    expect(screen.getByTestId('document-forward-message')).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
    expect(screen.getByText('Grace Hopper')).toBeInTheDocument();
    // The document's own conversation is not a destination for its own message.
    expect(screen.queryByText('design')).toBeNull();
  });

  it('says where the message will say it came from', () => {
    renderPanel();
    openPicker();
    expect(screen.getByTestId('document-forward-message-origin')).toHaveTextContent('#design');
  });

  it('joins the destination, then posts the message with its original author', async () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByText('platform'));

    expect(wire.sendMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      service: 'chat', action: 'join', channel: 'room:platform',
    });

    await wire.emit({ type: 'chat', action: 'joined', channel: 'room:platform' });

    const sent = wire.sendMessage.mock.calls.at(-1)?.[0] as {
      action: string; channel: string; message: string; metadata: Record<string, unknown>;
    };
    expect(sent.action).toBe('send');
    expect(sent.channel).toBe('room:platform');
    expect(sent.message).toContain('Hank Anderson');
    expect(sent.message).toContain('#design');
    expect(sent.metadata.forwardedFrom).toMatchObject({
      messageId: 'm-orig', channel: 'room:design', channelLabel: '#design', author: 'Hank Anderson', authorUserId: 'u-hank',
    });
  });

  // Closing on the click would report a delivery nothing has confirmed.
  it('stays open until the destination echoes the message back', async () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByText('platform'));
    await wire.emit({ type: 'chat', action: 'joined', channel: 'room:platform' });

    expect(screen.getByTestId('document-forward-message')).toBeInTheDocument();

    const sent = wire.sendMessage.mock.calls.at(-1)?.[0] as { metadata: { forwardId: string } };
    await wire.emit({
      type: 'chat',
      action: 'message',
      channel: 'room:platform',
      message: { metadata: { forwardId: sent.metadata.forwardId } },
    });

    await waitFor(() => expect(screen.queryByTestId('document-forward-message')).toBeNull());
  });

  it('keeps the picker open and says why when the gateway refuses', async () => {
    renderPanel();
    openPicker();
    fireEvent.click(screen.getByText('platform'));
    await wire.emit({
      type: 'error',
      service: 'chat',
      error: { code: 'CHAT_NOT_A_MEMBER', message: 'You are not a member of this channel' },
    });

    await waitFor(() =>
      expect(screen.getByTestId('document-forward-message-error')).toHaveTextContent('not a member'));
    expect(screen.getByTestId('document-forward-message')).toBeInTheDocument();
  });
});
