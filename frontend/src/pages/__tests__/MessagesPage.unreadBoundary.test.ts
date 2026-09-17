// Where the "New" line goes when nobody pressed "Mark as unread".
//
// The line existed, and drew correctly, for exactly one gesture: marking a
// conversation unread. Arriving at a channel that simply HAS unread messages —
// the case the line is for, and the one Teams uses it for — drew nothing,
// because that was the only boundary the page ever supplied.

import { describe, it, expect } from 'vitest';
import { unreadBoundaryFromCount } from '../MessagesPage';

const at = (n: number) => ({ timestamp: `2026-09-16T10:0${n}:00.000Z` });

describe('unreadBoundaryFromCount', () => {
  it('points at the first unread message, not the last read one', () => {
    // Five loaded, two unread: the line belongs above the fourth.
    const msgs = [at(0), at(1), at(2), at(3), at(4)];
    expect(unreadBoundaryFromCount(msgs, 2)).toBe(msgs[3].timestamp);
  });

  it('draws nothing when there is nothing unread', () => {
    expect(unreadBoundaryFromCount([at(0), at(1)], 0)).toBeUndefined();
  });

  it('draws nothing when every loaded message is unread', () => {
    // A line above the whole transcript marks nothing — there is no "where you
    // got to" to point at, and the reader is at the start either way.
    expect(unreadBoundaryFromCount([at(0), at(1)], 2)).toBeUndefined();
  });

  it('draws nothing when the count exceeds what is loaded', () => {
    // The join push carries twenty; the count comes from notifications and can
    // be larger. Indexing off the front would be a negative index.
    expect(unreadBoundaryFromCount([at(0), at(1)], 9)).toBeUndefined();
  });

  it('survives a message with no timestamp rather than inventing one', () => {
    const msgs = [at(0), {}, at(2)];
    expect(unreadBoundaryFromCount(msgs, 2)).toBeUndefined();
  });

  it('handles an empty transcript', () => {
    expect(unreadBoundaryFromCount([], 3)).toBeUndefined();
  });
});
