// Getting a notice into the room exactly once.
//
// The decision of WHAT is worth a message lives in roomNotice.ts and is tested
// next door. What this suite guards is the delivery, and specifically the four
// ways delivery gets it wrong: posting into a channel the gateway has not
// acked (a send it silently refuses), posting nothing at all because the
// document has no room and treating that as a failure, posting the same fact
// twice, and — the one that would be discovered by a room full of duplicates
// rather than by a test — replaying anything on load.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoomActivityNotices } from '../useRoomActivityNotices';
import type { GatewayMessage } from '../../../types/gateway';

const CHANNEL = 'room:design';

function harness(overrides: Partial<Parameters<typeof useRoomActivityNotices>[0]> = {}) {
  const sendMessage = vi.fn();
  const publish = vi.fn();
  const handlers: Array<(m: GatewayMessage) => void> = [];
  const onMessage = (h: (m: GatewayMessage) => void) => {
    handlers.push(h);
    return () => {
      const i = handlers.indexOf(h);
      if (i >= 0) handlers.splice(i, 1);
    };
  };

  const view = renderHook((props: Record<string, unknown>) =>
    useRoomActivityNotices({
      channel: CHANNEL,
      documentId: 'doc-42',
      documentTitle: 'Q3 Launch Plan',
      displayName: 'Ada',
      sendMessage,
      onMessage,
      connectionState: 'connected',
      publish,
      ...overrides,
      ...props,
    }),
  { initialProps: {} });

  return { view, sendMessage, publish, handlers };
}

/**
 * Replay the gateway's `chat/joined` ack.
 *
 * Load-bearing, not ceremony: `handleJoinChannel` acks asynchronously and
 * `handleSendMessage` rejects outright on a channel this connection has not
 * joined. A test that skipped this would be asserting a send a real gateway
 * refuses.
 */
function joinAck(handlers: Array<(m: GatewayMessage) => void>, channel = CHANNEL) {
  act(() => {
    // Iterate a copy: the hook unsubscribes from inside its own handler.
    for (const h of [...handlers]) {
      h({ type: 'chat', action: 'joined', channel } as unknown as GatewayMessage);
    }
  });
}

/** Only the frames that put something in the room. */
const sends = (sendMessage: ReturnType<typeof vi.fn>) =>
  sendMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((f) => f.service === 'chat' && f.action === 'send');

const joins = (sendMessage: ReturnType<typeof vi.fn>) =>
  sendMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((f) => f.service === 'chat' && f.action === 'join');

/** Publish an event and let the microtask batch flush. */
async function publishEvent(
  result: { current: (t: string, d: Record<string, unknown>) => void },
  eventType: string,
  detail: Record<string, unknown> = {},
) {
  await act(async () => {
    result.current(eventType, detail);
    await Promise.resolve();
  });
}

beforeEach(() => vi.clearAllMocks());

describe('the activity bus is never disturbed', () => {
  it('publishes every event to the bus, relayed or not', async () => {
    const { view, publish } = harness();
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });
    await publishEvent(view.result, 'doc.add_item', { sectionTitle: 'Pricing' });

    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenNthCalledWith(1, 'doc.comment', { text: 'hi' });
    expect(publish).toHaveBeenNthCalledWith(2, 'doc.add_item', { sectionTitle: 'Pricing' });
  });

  it('still publishes to the bus when the document has no room', async () => {
    // The page's own activity feed must not depend on whether the document
    // happens to belong to a conversation.
    const { view, publish, sendMessage } = harness({ channel: null });
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('joining before sending', () => {
  it('holds the notice until the gateway acks the join', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { text: 'cut scope' });

    // Joined, but nothing posted yet — a send here is one the gateway refuses.
    expect(joins(sendMessage)).toHaveLength(1);
    expect(joins(sendMessage)[0].channel).toBe(CHANNEL);
    expect(sends(sendMessage)).toHaveLength(0);

    joinAck(handlers);
    expect(sends(sendMessage)).toHaveLength(1);
  });

  it('ignores an ack for a different channel', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { text: 'cut scope' });
    joinAck(handlers, 'room:support');
    expect(sends(sendMessage)).toHaveLength(0);
  });

  it('does not re-join once this connection is already in the channel', async () => {
    // Joining is not free: the gateway re-pushes the channel's history on
    // every join, which would reset the docked chat panel to the last 20
    // messages — silently retiring "Load earlier" — every time somebody
    // commented.
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'one' });
    joinAck(handlers);
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'two' });

    expect(joins(sendMessage)).toHaveLength(1);
    // ...and the second notice posts immediately, with no ack to wait for.
    expect(sends(sendMessage)).toHaveLength(2);
  });

  it('counts a join the CHAT PANEL made, because they share one connection', async () => {
    // The panel's own `useChat` joins this exact channel when it opens. If
    // that did not count, every notice would push the panel's history back to
    // the last 20 for no reason.
    const { view, sendMessage, handlers } = harness();
    joinAck(handlers); // as if the panel had opened
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });

    expect(joins(sendMessage)).toHaveLength(0);
    expect(sends(sendMessage)).toHaveLength(1);
  });

  it('re-joins after the connection leaves the channel', async () => {
    // Closing the panel unmounts its `useChat`, which leaves the channel out
    // from under us. A membership flag that went stale here would send into a
    // channel the gateway has us out of — rejected out of band, surfaced
    // nowhere.
    const { view, sendMessage, handlers } = harness();
    joinAck(handlers);
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'one' });
    expect(joins(sendMessage)).toHaveLength(0);

    act(() => {
      for (const h of [...handlers]) {
        h({ type: 'chat', action: 'left', channel: CHANNEL } as unknown as GatewayMessage);
      }
    });
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'two' });

    expect(joins(sendMessage)).toHaveLength(1);
    expect(sends(sendMessage)).toHaveLength(1); // the second is still waiting
    joinAck(handlers);
    expect(sends(sendMessage)).toHaveLength(2);
  });

  it('re-joins after a reconnect, because the subscription lived on the server', async () => {
    const { view, sendMessage, handlers } = harness();
    joinAck(handlers);
    view.rerender({ connectionState: 'disconnected' });
    view.rerender({ connectionState: 'connected' });
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });

    expect(joins(sendMessage)).toHaveLength(1);
  });

  it('posts into the channel it was given, never one it derived itself', async () => {
    // The channel comes from documentRoom + roomFeedChannel, already resolved.
    // A one-character disagreement puts the notice in a thread nobody reads,
    // which looks exactly like the feature not working.
    const { view, sendMessage, handlers } = harness({ channel: 'chat:call:standup-2026-09' });
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });
    joinAck(handlers, 'chat:call:standup-2026-09');

    expect(sends(sendMessage)[0].channel).toBe('chat:call:standup-2026-09');
  });
});

describe('a notice, not a chat message', () => {
  it('marks the message system:true, which is what disables reply and pin', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.lifecycle', { action: 'finalize' });
    joinAck(handlers);

    const meta = sends(sendMessage)[0].metadata as Record<string, unknown>;
    expect(meta.system).toBe(true);
  });

  it('is attributed to the person who did the thing', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.lifecycle', { action: 'finalize' });
    joinAck(handlers);

    expect((sends(sendMessage)[0].metadata as Record<string, unknown>).displayName).toBe('Ada');
    // ...and therefore does NOT repeat the name in the body, which would read
    // "Ada — Ada finalized ...".
    expect(sends(sendMessage)[0].message).not.toContain('Ada');
  });

  it('carries the fact structurally as well as in prose', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });
    joinAck(handlers);

    const meta = sends(sendMessage)[0].metadata as { docNotice?: Record<string, unknown> };
    expect(meta.docNotice).toMatchObject({
      event: 'doc.comment',
      documentId: 'doc-42',
      title: 'Q3 Launch Plan',
    });
  });

  it('stays well inside the shared 4096-byte metadata budget', async () => {
    // Attachments can exhaust that budget on their own, and the gateway sheds
    // the LARGEST keys when it does — so a fat notice would not fail loudly,
    // it would quietly evict somebody's attachment.
    const { view, sendMessage, handlers } = harness({ documentTitle: 'T'.repeat(500) });
    await publishEvent(view.result, 'doc.comment', { text: 'x'.repeat(500) });
    joinAck(handlers);

    const meta = sends(sendMessage)[0].metadata;
    expect(JSON.stringify(meta).length).toBeLessThan(1000);
    expect(Object.keys(meta as object).length).toBeLessThanOrEqual(20);
  });
});

describe('not posting twice', () => {
  it('collapses the comment and the mention that one comment publishes', async () => {
    // handleAddComment publishes both, back to back, in one callback.
    const { view, sendMessage, handlers } = harness();
    await act(async () => {
      view.result.current('doc.comment', { sectionId: 's1', text: 'hey @Ana' });
      view.result.current('doc.mention', {
        sectionId: 's1', mentionedNames: ['Ana'], commentText: 'hey @Ana',
      });
      await Promise.resolve();
    });
    joinAck(handlers);

    const posted = sends(sendMessage);
    expect(posted).toHaveLength(1);
    expect(posted[0].message).toContain('mentioned Ana');
    // One join for the batch, not one per notice.
    expect(joins(sendMessage)).toHaveLength(1);
  });

  it('posts one notice when the same act is published twice', async () => {
    // A double-submit, or a handler re-run by a remount while the first send
    // was still in the air.
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.unresolve_thread', { sectionId: 's1', commentId: 'c9' });
    joinAck(handlers);
    await publishEvent(view.result, 'doc.unresolve_thread', { sectionId: 's1', commentId: 'c9' });
    joinAck(handlers);

    expect(sends(sendMessage)).toHaveLength(1);
  });

  it('still posts a genuinely different act', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'one' });
    joinAck(handlers);
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'two' });
    joinAck(handlers);

    expect(sends(sendMessage)).toHaveLength(2);
  });

  it('replays nothing when a document is re-opened', async () => {
    // This hook never reads history — not chat history, not the activity
    // bus's own hydration — so a page load is silent by construction. The
    // remount here is the reload.
    const { view, sendMessage } = harness();
    view.unmount();
    const second = harness();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(second.sendMessage).not.toHaveBeenCalled();
  });
});

describe('a document with no room says nothing, and that is not an error', () => {
  it('sends no frame at all', async () => {
    const { view, sendMessage } = harness({ channel: null });
    for (const t of ['doc.comment', 'doc.mention', 'doc.lifecycle', 'doc.unresolve_thread']) {
      await publishEvent(view.result, t, { text: 'x', action: 'finalize', mentionedNames: ['Ana'] });
    }
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('a socket that is not there', () => {
  it('drops the notice rather than recording it as posted', async () => {
    // `sendMessage` on a closed socket silently does nothing, so recording a
    // dropped notice as sent would lose it permanently.
    const { view, sendMessage } = harness({ connectionState: 'disconnected' });
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'hi' });
    expect(sendMessage).not.toHaveBeenCalled();

    view.rerender({ connectionState: 'connected' });
    await publishEvent(view.result, 'doc.comment', { sectionId: 's1', text: 'hi' });
    expect(joins(sendMessage)).toHaveLength(1);
  });
});

describe('cleanup', () => {
  it('does not post a batch whose join lands after the page is gone', async () => {
    const { view, sendMessage, handlers } = harness();
    await publishEvent(view.result, 'doc.comment', { text: 'hi' });
    view.unmount();
    joinAck(handlers);

    expect(sends(sendMessage)).toHaveLength(0);
  });
});
