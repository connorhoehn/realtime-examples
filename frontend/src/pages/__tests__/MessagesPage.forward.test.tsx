// Forwarding a message into another conversation — the app's half.
//
// ChatPanel decides WHICH messages offer Forward (its own suite pins that:
// words only, never a card, a notice, an attachment or a deleted row). What is
// guarded here is everything the app owns once a message has been picked:
//
//   1. the destination list is the conversations this person is in, minus the
//      one the message is already in;
//   2. the forward is JOINED before it is SENT, because the gateway refuses a
//      send from a client that has not subscribed to the channel;
//   3. the posted message carries the original author and the origin channel —
//      in the TEXT, so a client that has never heard of `forwardedFrom` still
//      shows whose words these are;
//   4. nothing reports success until the gateway echoes the message back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationItem } from '@connorhoehn/ui-components/social';
import { ForwardMessageDialog } from '../../components/social/ForwardMessageDialog';
import {
  composeForwardBody,
  forwardedFromMetadata,
  useForwardMessage,
  type ForwardSource,
} from '../../hooks/useForwardMessage';
import type { GatewayMessage } from '../../types/gateway';
import { conversationTitle } from '../MessagesPage';

afterEach(cleanup);

const ORIGINAL: ForwardSource = {
  messageId: 'm-orig',
  channel: 'room:design',
  channelLabel: '#design',
  author: 'Hank Anderson',
  authorUserId: 'u-hank',
  text: 'the upload path is live',
  timestamp: '2026-09-05T07:48:00Z',
};

// ---------------------------------------------------------------------------
// What gets posted
// ---------------------------------------------------------------------------

describe('what a forward puts on the wire', () => {
  // The whole reason forwarding exists: the alternative is copying the words
  // by hand and losing who said them.
  it('names the author and the origin in the text itself', () => {
    const body = composeForwardBody(ORIGINAL);
    expect(body).toContain('Hank Anderson');
    expect(body).toContain('#design');
    expect(body).toContain('the upload path is live');
  });

  // An old client, a notification preview and the conversation-list preview
  // all render `content` and nothing else. If the attribution only lived in
  // metadata, every one of them would show an unattributed quote.
  it('degrades to a self-describing sentence, not a bare quote', () => {
    expect(composeForwardBody(ORIGINAL).split('\n')[0])
      .toBe('Forwarded from #design — Hank Anderson:');
  });

  // The gateway rejects a send over 1000 characters outright — a forward that
  // silently does nothing. The header is what survives the clamp: an excerpt
  // with a source beats a full sentence from nobody.
  it('clamps a long message and keeps the attribution intact', () => {
    const body = composeForwardBody({ ...ORIGINAL, text: 'x'.repeat(4000) });
    expect(body.length).toBeLessThanOrEqual(1000);
    expect(body).toContain('Forwarded from #design — Hank Anderson:');
    expect(body.endsWith('…')).toBe(true);
  });

  // The words live in `content`, once. Two copies disagree the moment one of
  // them is edited.
  it('does not duplicate the text into metadata', () => {
    const meta = forwardedFromMetadata(ORIGINAL);
    expect(meta).not.toHaveProperty('text');
    expect(meta).toMatchObject({
      messageId: 'm-orig',
      channel: 'room:design',
      channelLabel: '#design',
      author: 'Hank Anderson',
      authorUserId: 'u-hank',
    });
  });

  // `replyTo` nests a message under its target when the two share a channel
  // and offers a jump to it. A forward's original is elsewhere, so riding
  // that field would thread the forward under the original and hand the
  // reader a jump that finds nothing.
  it('is not a replyTo', () => {
    expect(forwardedFromMetadata(ORIGINAL)).not.toHaveProperty('replyTo');
  });
});

// ---------------------------------------------------------------------------
// The transport
// ---------------------------------------------------------------------------

function socket() {
  const handlers: Array<(m: GatewayMessage) => void> = [];
  return {
    sendMessage: vi.fn(),
    onMessage: (h: (m: GatewayMessage) => void) => {
      handlers.push(h);
      return () => { handlers.splice(handlers.indexOf(h), 1); };
    },
    emit: (m: Record<string, unknown>) => act(() => {
      for (const h of [...handlers]) h(m as unknown as GatewayMessage);
    }),
  };
}

function Harness({
  wire,
  connectionState = 'connected' as const,
  onResult,
}: {
  wire: ReturnType<typeof socket>;
  connectionState?: 'connected' | 'disconnected';
  onResult?: (ok: boolean) => void;
}) {
  const f = useForwardMessage({
    sendMessage: wire.sendMessage,
    onMessage: wire.onMessage,
    connectionState,
    displayName: 'Carol Nguyen',
  });
  return (
    <>
      <button
        type="button"
        data-testid="go"
        onClick={() => {
          void f.forward(ORIGINAL, { channel: 'chat:dm:u-ada:u-carol', label: 'Ada Lovelace' })
            .then((ok) => onResult?.(ok));
        }}
      >
        forward
      </button>
      <span data-testid="state">{f.forwarding ? 'sending' : 'idle'}</span>
      <span data-testid="error">{f.error ?? ''}</span>
    </>
  );
}

describe('posting the forward', () => {
  let wire: ReturnType<typeof socket>;
  beforeEach(() => { wire = socket(); });

  it('joins the destination before sending, because the gateway refuses otherwise', async () => {
    render(<Harness wire={wire} />);
    fireEvent.click(screen.getByTestId('go'));

    expect(wire.sendMessage).toHaveBeenCalledTimes(1);
    expect(wire.sendMessage.mock.calls[0][0]).toMatchObject({
      service: 'chat', action: 'join', channel: 'chat:dm:u-ada:u-carol',
    });

    await wire.emit({ type: 'chat', action: 'joined', channel: 'chat:dm:u-ada:u-carol' });
    expect(wire.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('carries the original author and where it came from', async () => {
    render(<Harness wire={wire} />);
    fireEvent.click(screen.getByTestId('go'));
    await wire.emit({ type: 'chat', action: 'joined', channel: 'chat:dm:u-ada:u-carol' });

    const sent = wire.sendMessage.mock.calls[1][0] as {
      channel: string; message: string; metadata: Record<string, unknown>;
    };
    expect(sent.channel).toBe('chat:dm:u-ada:u-carol');
    expect(sent.message).toContain('Hank Anderson');
    expect(sent.message).toContain('#design');
    expect(sent.metadata.forwardedFrom).toMatchObject({
      messageId: 'm-orig', channel: 'room:design', author: 'Hank Anderson',
    });
    // The forwarder's own name, the way every other send stamps it. The
    // ORIGINAL author is in forwardedFrom; these are different people and the
    // message has to say both.
    expect(sent.metadata.displayName).toBe('Carol Nguyen');
  });

  // A send over a closed socket does nothing and returns nothing; a refused
  // one comes back as an out-of-band error frame. Both look like success from
  // the caller's side, which is why the receipt is the gateway's own echo.
  it('resolves only once the destination echoes the message back', async () => {
    const onResult = vi.fn();
    render(<Harness wire={wire} onResult={onResult} />);
    fireEvent.click(screen.getByTestId('go'));
    await wire.emit({ type: 'chat', action: 'joined', channel: 'chat:dm:u-ada:u-carol' });

    expect(screen.getByTestId('state')).toHaveTextContent('sending');
    expect(onResult).not.toHaveBeenCalled();

    const sent = wire.sendMessage.mock.calls[1][0] as { metadata: { forwardId: string } };
    await wire.emit({
      type: 'chat',
      action: 'message',
      channel: 'chat:dm:u-ada:u-carol',
      message: { metadata: { forwardId: sent.metadata.forwardId } },
    });

    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(screen.getByTestId('state')).toHaveTextContent('idle');
  });

  // The picker only ever offers conversations this person is in, so this
  // should be unreachable — but "unreachable" is not "silent".
  it('surfaces a refusal from the gateway instead of swallowing it', async () => {
    const onResult = vi.fn();
    render(<Harness wire={wire} onResult={onResult} />);
    fireEvent.click(screen.getByTestId('go'));
    await wire.emit({
      type: 'error',
      service: 'chat',
      error: { code: 'CHAT_NOT_A_MEMBER', message: 'You are not a member of this channel' },
    });

    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
    expect(screen.getByTestId('error')).toHaveTextContent('not a member');
  });

  it('refuses to pretend a forward was sent while the socket is down', async () => {
    const onResult = vi.fn();
    render(<Harness wire={wire} connectionState="disconnected" onResult={onResult} />);
    fireEvent.click(screen.getByTestId('go'));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
    expect(wire.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId('error')).toHaveTextContent('Not connected');
  });

  it('cannot forward a message with nothing in it', async () => {
    const onResult = vi.fn();
    function Blank() {
      const f = useForwardMessage({
        sendMessage: wire.sendMessage, onMessage: wire.onMessage, connectionState: 'connected',
      });
      return (
        <button
          type="button"
          data-testid="go"
          onClick={() => { void f.forward({ ...ORIGINAL, text: '   ' }, { channel: 'c', label: 'C' }).then(onResult); }}
        >
          forward
        </button>
      );
    }
    render(<Blank />);
    fireEvent.click(screen.getByTestId('go'));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
    expect(wire.sendMessage).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The picker
// ---------------------------------------------------------------------------

const DESTINATIONS: ConversationItem[] = [
  { channel: 'room:design', kind: 'channel', name: 'design', peers: [] },
  { channel: 'room:platform', kind: 'channel', name: 'platform', peers: [] },
  { channel: 'chat:dm:u-ada:u-carol', peers: [{ userId: 'u-ada', displayName: 'Ada Lovelace' }] },
];

describe('the destination picker', () => {
  // Forwarding a message into the thread it is already in is a no-op that
  // reads as a bug.
  it('offers channels and people, but never the conversation it came from', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        originLabel="#design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByText('platform')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.queryByText('design')).toBeNull();
  });

  it('hands back the channel that was picked', () => {
    const onPick = vi.fn();
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        onPick={onPick}
      />,
    );
    fireEvent.click(screen.getByText('platform'));
    expect(onPick).toHaveBeenCalledWith('room:platform');
  });

  // The sender is the only check on a private room's words reaching a wider
  // one, so the fact has to be in front of them when they choose.
  it('says the message will arrive stamped with where it came from', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        originLabel="#design"
        author="Hank Anderson"
        preview="the upload path is live"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-origin')).toHaveTextContent('#design');
    // And which message is being moved — a list of rooms with no quote above
    // it does not say what the click three seconds ago landed on.
    expect(screen.getByTestId('forward-message-preview')).toHaveTextContent('Hank Anderson');
  });

  it('separates "you are in nothing else" from "nothing matches that"', () => {
    const { rerender } = render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={[DESTINATIONS[0]]}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-empty')).toBeInTheDocument();

    rerender(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Find a conversation to forward to'), {
      target: { value: 'zzz' },
    });
    expect(screen.getByTestId('forward-message-no-match')).toBeInTheDocument();
  });

  it('shows a refusal in place rather than closing on it', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        error="You are not a member of this channel"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-error')).toHaveTextContent('not a member');
  });
});

describe('conversationTitle', () => {
  it('calls a channel by its name behind a #, and a DM by whoever is in it', () => {
    expect(conversationTitle(DESTINATIONS[0])).toBe('#design');
    expect(conversationTitle(DESTINATIONS[2])).toBe('Ada Lovelace');
  });
});
