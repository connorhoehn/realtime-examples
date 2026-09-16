import { describe, expect, it } from 'vitest';
import { isMuted } from '../useConversations';

describe('isMuted', () => {
  it('is true only while the mute is still in the future', () => {
    expect(isMuted({ mutedUntil: new Date(Date.now() + 60_000).toISOString() })).toBe(true);
    expect(isMuted({ mutedUntil: new Date(Date.now() - 60_000).toISOString() })).toBe(false);
    expect(isMuted({ mutedUntil: null })).toBe(false);
    expect(isMuted({})).toBe(false);
  });
});
