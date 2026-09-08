// The MIRROR must agree with the ORIGINAL.
//
// `lib/dmChannel.ts` is a hand-written copy of realtime-modules'
// `chat/dmChannels` — it exists only because that subpath also exports the
// server-side ChatService, so importing it in the browser drags server code
// into the bundle. Its own header says it "MUST stay in lock-step", and until
// now nothing checked that it did. Drift there is not cosmetic: the gateway
// parses membership out of the SAME name, so a channel this file computes
// differently is a CHAT_DM_FORBIDDEN, and a cliff this file puts in a
// different place is a conversation that silently reaches nobody.
//
// So these do not re-state the rules; they run BOTH implementations and
// compare. A change to either side that the other does not follow goes red.

import { describe, it, expect } from 'vitest';
import {
  dmChatChannelFor as mirrorChannelFor,
  dmChannelMembers as mirrorMembers,
  isDmChatChannel as mirrorIsDm,
  isHashedDmGroupChannel,
  DM_CHANNEL_PREFIX,
  DM_GROUP_CHANNEL_PREFIX,
} from '../dmChannel';
import {
  dmChatChannelFor as libChannelFor,
  dmChannelMembers as libMembers,
  isDmChatChannel as libIsDm,
  DM_CHANNEL_NAME_MAX_LENGTH,
} from '@connorhoehn/realtime-modules/chat';

/** Ids that stay under the cap, and ids long enough to blow past it. */
const SHORT = ['dev-hank', 'dev-alice', 'dev-bob'];
const LONG = [
  'dev-e2e-hank-verylongnoncehere',
  'dev-e2e-alice-verylongnoncehere',
  'dev-e2e-bob-verylongnoncehere',
  'dev-e2e-carol-verylongnoncehere',
];

const CASES: string[][] = [
  ['dev-hank', 'dev-alice'],
  ['dev-alice', 'dev-hank'],          // order must not matter
  ['dev-hank', 'dev-hank', 'dev-alice'], // dupes must not matter
  SHORT,
  LONG.slice(0, 2),
  LONG.slice(0, 3),
  LONG,
];

describe('dmChannel mirrors realtime-modules', () => {
  it.each(CASES)('derives the same channel for %s…', async (...ids: string[]) => {
    expect(await mirrorChannelFor(ids)).toBe(libChannelFor(ids));
  });

  it('agrees on where the hashed cliff is', async () => {
    // Not asserted as a magic number — walked up to it, so the test finds the
    // boundary itself and fails if either side moves it.
    let members = ['dev-a'];
    let plain: string | null = null;
    let hashed: string | null = null;
    for (let i = 0; i < 40 && !hashed; i += 1) {
      members = [...members, `dev-participant-number-${i}`];
      const channel = await mirrorChannelFor(members);
      expect(channel).toBe(libChannelFor(members));
      if (isHashedDmGroupChannel(channel)) hashed = channel;
      else plain = channel;
    }
    expect(plain).not.toBeNull();
    expect((plain as string).length).toBeLessThanOrEqual(DM_CHANNEL_NAME_MAX_LENGTH);
    expect(hashed).not.toBeNull();
    expect(hashed as string).toMatch(/^chat:dmg:[0-9a-f]{24}$/);
  });

  it('agrees on which names are DMs at all — both forms', async () => {
    const group = await mirrorChannelFor(LONG);
    for (const channel of ['chat:dm:a:b', group, 'room:design', 'general', '']) {
      expect(mirrorIsDm(channel)).toBe(libIsDm(channel));
    }
    // The trap, stated: the two prefixes are DISJOINT, so a lone
    // `startsWith(DM_CHANNEL_PREFIX)` drops every large group.
    expect(group.startsWith(DM_CHANNEL_PREFIX)).toBe(false);
    expect(group.startsWith(DM_GROUP_CHANNEL_PREFIX)).toBe(true);
    expect(mirrorIsDm(group)).toBe(true);
  });

  it('agrees on which names give their membership back', async () => {
    for (const ids of [SHORT, LONG]) {
      const channel = await mirrorChannelFor(ids);
      expect(mirrorMembers(channel)).toEqual(libMembers(channel));
    }
    // Null from a hashed group means "not derivable", NOT "nobody" — the
    // distinction six hand-rolled checks got wrong.
    expect(mirrorMembers(await mirrorChannelFor(LONG))).toBeNull();
    expect(mirrorMembers(await mirrorChannelFor(SHORT))).toEqual([...SHORT].sort());
  });

  it('rejects the ids that would corrupt the parse', async () => {
    await expect(mirrorChannelFor(['a:b', 'c'])).rejects.toThrow(/must not contain/);
    await expect(mirrorChannelFor([])).rejects.toThrow();
  });

  it('isHashedDmGroupChannel selects only the hashed form', async () => {
    expect(isHashedDmGroupChannel(await mirrorChannelFor(LONG))).toBe(true);
    expect(isHashedDmGroupChannel(await mirrorChannelFor(SHORT))).toBe(false);
    expect(isHashedDmGroupChannel('room:design')).toBe(false);
    expect(isHashedDmGroupChannel(null)).toBe(false);
  });
});
