// The destination picker, and where it opens.
//
// It was a centred 520px card over a dimmed page — the last of the chat
// surfaces' modals still shaped that way, and the one least entitled to it:
// picking a destination is started from one button on one message's hover bar.
// What is guarded here is that it now opens AT that button, that the button
// actually survives the trip from the panel to the host's anchor ref, and that
// the two empty states still tell their two different stories.
//
// What the picker DOES once a destination is clicked — join, send, wait for
// the gateway's echo — lives in MessagesPage.forward.test.tsx.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { ChatPanel, type ConversationItem } from '@connorhoehn/ui-components/social';
import { ForwardMessageDialog } from '../ForwardMessageDialog';
import { openMessageActions } from '../../../test-utils/messageActions';
import type { ForwardableMessage } from '../../../hooks/useForwardMessage';

afterEach(cleanup);

const DESTINATIONS: ConversationItem[] = [
  { channel: 'room:design', kind: 'channel', name: 'design', peers: [] },
  { channel: 'room:platform', kind: 'channel', name: 'platform', peers: [] },
  { channel: 'chat:dm:u-ada:u-carol', peers: [{ userId: 'u-ada', displayName: 'Ada Lovelace' }] },
];

describe('where the picker opens', () => {
  it('hangs off the button it was opened from instead of dimming the page', () => {
    const anchor = { current: document.createElement('button') };
    render(
      <ForwardMessageDialog
        open
        anchor={anchor}
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-popover')).toBeInTheDocument();
    // The backdrop is the centred fallback, and it is what the complaint was
    // about: a dimmed room for a two-second decision.
    expect(screen.queryByTestId('forward-message-backdrop')).toBeNull();
  });

  // Not a failure — the honest shape when a caller has nothing to point at.
  it('falls back to centred when there is no trigger to point at', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-backdrop')).toBeInTheDocument();
  });

  // The rows forward on click, so a confirm button beside them would have
  // nothing to act on. Cancel is still owed to anyone who opened it by mistake.
  it('offers no confirm button, only a way out', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={DESTINATIONS}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('forward-message-submit')).toBeNull();
    expect(screen.getByTestId('forward-message-cancel')).toBeInTheDocument();
  });
});

// The whole reason `onForwardMessage` grew a second argument. A transcript has
// one Forward button per message and the host that owns the picker cannot tell
// which was pressed, so the panel has to hand it over — and it has to arrive
// as a real element, not a detached one, or the popover positions against
// nothing.
describe('the trigger, from a real click on the action bar', () => {
  function Host() {
    const [forwarding, setForwarding] = useState<ForwardableMessage | null>(null);
    const forwardAnchor = useRef<HTMLElement | null>(null);
    return (
      <>
        <ChatPanel
          messages={[{
            id: 'm-42',
            clientId: 'c1',
            content: 'the upload path is live',
            displayName: 'Hank Anderson',
            timestamp: '2026-09-05T07:48:00Z',
          }] as never}
          onSend={() => {}}
          currentUserId="u-me"
          onForwardMessage={(m, trigger) => {
            forwardAnchor.current = trigger;
            setForwarding(m as ForwardableMessage);
          }}
        />
        <ForwardMessageDialog
          open={forwarding !== null}
          anchor={forwardAnchor}
          onClose={() => setForwarding(null)}
          destinations={DESTINATIONS}
          originChannel="room:design"
          onPick={vi.fn()}
        />
        <span data-testid="anchored-to">{forwardAnchor.current?.getAttribute('data-testid') ?? ''}</span>
      </>
    );
  }

  it('reaches the host, which anchors the picker to it', () => {
    render(<Host />);
    openMessageActions();
    fireEvent.click(screen.getByTestId('message-actions-forward'));
    expect(screen.getByTestId('anchored-to')).toHaveTextContent('message-actions-forward');
    expect(screen.getByTestId('forward-message-popover')).toBeInTheDocument();
    expect(screen.queryByTestId('forward-message-backdrop')).toBeNull();
  });
});

// Two sentences because they are two problems, and the one the list could tell
// on its own ("No conversations") is neither of them.
describe('the two empty states', () => {
  it('says you are in nothing else, and offers no search to fix it', () => {
    render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={[DESTINATIONS[0]]}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-empty')).toHaveTextContent('Nowhere to send it');
    expect(screen.getByTestId('forward-message-empty')).toHaveTextContent('not in another conversation yet');
    // Filtering an empty list is a box that cannot help.
    expect(screen.queryByLabelText('Find a conversation to forward to')).toBeNull();
  });

  it('says nothing matched THAT, naming what was typed', () => {
    render(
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
    const empty = screen.getByTestId('forward-message-no-match');
    expect(empty).toHaveTextContent('Nothing matches “zzz”');
    expect(empty).toHaveTextContent("Try part of a channel or a person's name.");
    expect(screen.queryByTestId('forward-message-empty')).toBeNull();
  });

  // Drawn glyphs, not 💬/🔍: a colour emoji ignores `currentColor`, so it
  // stayed bright on chrome that had gone muted, and its shape is the
  // platform's font rather than this design's.
  it('marks both with a drawn glyph that takes the surrounding colour', () => {
    const { rerender } = render(
      <ForwardMessageDialog
        open
        onClose={vi.fn()}
        destinations={[DESTINATIONS[0]]}
        originChannel="room:design"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByTestId('forward-message-empty').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('forward-message-empty').textContent).not.toMatch(/💬/);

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
    const noMatch = screen.getByTestId('forward-message-no-match');
    expect(noMatch.querySelector('svg')).not.toBeNull();
    expect(noMatch.textContent).not.toMatch(/🔍/);
  });
});
