// The rail showed "embedded-chat-audit" for a room called "Embedded chat
// audit". The slug is a URL-safe derivation of the name at creation time; it
// is not the name, and after a rename it is actively wrong.
import { describe, expect, it } from 'vitest';
import { channelDisplayName, roomNameIndex, roomSlugOf } from '../roomNames';

const index = roomNameIndex([
  { slug: 'embedded-chat-audit', name: 'Embedded chat audit' },
  { slug: 'blank', name: '   ' },
  { slug: 'nameless', name: null },
]);

describe('what a room channel is called', () => {
  it('shows the name the room actually has', () => {
    expect(channelDisplayName('room:embedded-chat-audit', index)).toBe('Embedded chat audit');
  });

  it('falls back to the slug, which is still recognisable', () => {
    // Not "Unknown room": a room we have not loaded yet is nameable by its
    // slug, and an apology is less true and less useful.
    expect(channelDisplayName('room:not-loaded-yet', index)).toBe('not-loaded-yet');
  });

  it('treats a blank name as no name', () => {
    // The server trims on write now, but a room made before that rule could
    // still be holding one, and a row with an empty title is unclickable.
    expect(channelDisplayName('room:blank', index)).toBe('blank');
    expect(channelDisplayName('room:nameless', index)).toBe('nameless');
  });

  it('works with no index at all — before the rooms have loaded', () => {
    expect(channelDisplayName('room:embedded-chat-audit')).toBe('embedded-chat-audit');
    expect(channelDisplayName('room:embedded-chat-audit', null)).toBe('embedded-chat-audit');
  });
});

describe('channels that are not rooms', () => {
  it('leaves a plain channel alone', () => {
    expect(channelDisplayName('general', index)).toBe('general');
  });

  it('leaves a DM channel alone — its name comes from the people in it', () => {
    expect(channelDisplayName('dm:dev-ada:dev-bob', index)).toBe('dm:dev-ada:dev-bob');
  });

  it('does not mistake a bare "room:" for a room', () => {
    expect(roomSlugOf('room:')).toBeNull();
    expect(channelDisplayName('room:', index)).toBe('room:');
  });
});
