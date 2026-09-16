// What a jump has to do, and where it is allowed to look.
//
// The version this hook was extracted from lived in MessagesPage with one
// panel's testid compiled into its selector, so the two halves came apart
// silently on every other surface: the highlight still fired, the scroll
// never did, and the only evidence was a message that did not move. Both
// halves are asserted here, and so is the scope — an unscoped query would
// find the SAME message id in a second transcript mounted beside the first.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useJumpToMessage } from '../useJumpToMessage';

// jsdom has no layout, so it implements neither of these. The hook's contract
// is WHICH element it asks to scroll, which is exactly what the spy records.
const scrollIntoView = vi.fn();
let rafQueue: FrameRequestCallback[] = [];

beforeEach(() => {
  scrollIntoView.mockClear();
  rafQueue = [];
  Element.prototype.scrollIntoView = scrollIntoView;
  // Fake timers first: they replace requestAnimationFrame too, and the frame
  // is what this hook waits for — installed the other way round, the queue
  // below is overwritten and nothing ever scrolls.
  vi.useFakeTimers();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  document.body.innerHTML = '';
});

/** The frame the hook waits for before it measures anything. */
function flushFrame() {
  const queued = rafQueue;
  rafQueue = [];
  act(() => { queued.forEach((cb) => cb(0)); });
}

function mountTranscript(testId: string, messageIds: string[]) {
  const panel = document.createElement('div');
  panel.setAttribute('data-testid', testId);
  for (const id of messageIds) {
    const row = document.createElement('div');
    row.setAttribute('data-message-id', id);
    panel.appendChild(row);
  }
  document.body.appendChild(panel);
  return panel;
}

describe('useJumpToMessage', () => {
  it('names the message it landed on, then stops naming it', () => {
    mountTranscript('thread', ['m-1']);
    const { result } = renderHook(() => useJumpToMessage('thread'));

    expect(result.current.highlightedMessageId).toBeNull();
    act(() => { result.current.jumpToMessage('m-1'); });
    expect(result.current.highlightedMessageId).toBe('m-1');

    // A highlight that never lifts is not a highlight — it reads as the
    // message being permanently marked.
    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.highlightedMessageId).toBeNull();
  });

  it('scrolls the message into the middle of the transcript it was asked for', () => {
    const panel = mountTranscript('thread', ['m-1', 'm-2']);
    const { result } = renderHook(() => useJumpToMessage('thread'));

    act(() => { result.current.jumpToMessage('m-2'); });
    flushFrame();

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(panel.querySelector('[data-message-id="m-2"]'));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  });

  it('will not scroll a message that is in somebody else\'s transcript', () => {
    // The chat page beside a document's own conversation: the same message id
    // is on screen twice, and a jump belongs to the panel it was clicked in.
    mountTranscript('other-thread', ['m-1']);
    const mine = mountTranscript('thread', ['m-2']);
    const { result } = renderHook(() => useJumpToMessage('thread'));

    act(() => { result.current.jumpToMessage('m-1'); });
    flushFrame();
    expect(scrollIntoView).not.toHaveBeenCalled();

    act(() => { result.current.jumpToMessage('m-2'); });
    flushFrame();
    expect(scrollIntoView.mock.instances[0]).toBe(mine.querySelector('[data-message-id="m-2"]'));
  });

  it('takes the container itself, for a host that renders it', () => {
    function Host() {
      const ref = useRef<HTMLDivElement>(null);
      const { jumpToMessage, highlightedMessageId } = useJumpToMessage(ref);
      return (
        <div ref={ref} data-highlighted={highlightedMessageId ?? ''}>
          <div data-message-id="m-9" data-testid="row" />
          <button type="button" data-testid="jump" onClick={() => jumpToMessage('m-9')}>Go</button>
        </div>
      );
    }
    render(<Host />);
    act(() => { screen.getByTestId('jump').click(); });
    flushFrame();

    expect(scrollIntoView.mock.instances[0]).toBe(screen.getByTestId('row'));
  });

  it('survives a jump aimed at a transcript that is not mounted', () => {
    const { result } = renderHook(() => useJumpToMessage('thread'));
    act(() => { result.current.jumpToMessage('m-1'); });
    expect(() => flushFrame()).not.toThrow();
    // Still said which message, so a host that renders the transcript later
    // has something to mark.
    expect(result.current.highlightedMessageId).toBe('m-1');
  });
});
