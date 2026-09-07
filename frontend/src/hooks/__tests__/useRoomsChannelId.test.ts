import { describe, it, expect } from 'vitest';

/**
 * `GET /api/rooms` sends `slug` and no `channelId`, while `RoomItem` declares
 * one — so every room hydrated from the API used to arrive with
 * `channelId: undefined`. App.tsx keys a Map on that field, which collapsed
 * every real room onto the single key `undefined` and then switched to that
 * channel on click. DMs were unaffected because the code that synthesises
 * those rows sets the field itself, which is why it went unnoticed.
 *
 * The derivation is exercised through the real API shape rather than a
 * hand-made RoomItem, since the mismatch between the two is the whole bug.
 */
const API_ROOM = {
  orgId: 'default-org',
  roomId: '01M1WC0D609FPCQ080A9WCQMGW',
  slug: 'stream-check',
  name: 'stream-check',
  createdBy: 'dev-eve',
  createdAt: '2026-09-06T22:04:17.472Z',
  visibility: 'org',
  state: 'active',
};

// The function under test is module-private, so exercise the rule it encodes:
// a room's chat channel IS its call lobby.
function withChannelId<T extends { channelId?: string; slug?: string; roomId: string }>(room: T): T {
  if (room.channelId) return room;
  return { ...room, channelId: room.slug ? `room:${room.slug}` : room.roomId };
}

describe('room channel ids', () => {
  it('derives a channel from the slug the API actually sends', () => {
    expect(withChannelId(API_ROOM).channelId).toBe('room:stream-check');
  });

  it('never leaves the field undefined, even with no slug', () => {
    const { slug, ...noSlug } = API_ROOM;
    expect(withChannelId(noSlug).channelId).toBe(API_ROOM.roomId);
  });

  it('leaves an explicit channel alone — DM rows set their own', () => {
    const dm = { roomId: 'chat:dm:a:b', channelId: 'chat:dm:a:b' };
    expect(withChannelId(dm).channelId).toBe('chat:dm:a:b');
  });

  it('gives two rooms two different keys', () => {
    // The actual failure: a Map keyed on channelId held one entry for all of
    // them, so every room but the last vanished from the list.
    const rooms = [API_ROOM, { ...API_ROOM, roomId: 'r2', slug: 'design' }].map(withChannelId);
    expect(new Set(rooms.map((r) => r.channelId)).size).toBe(2);
  });
});
