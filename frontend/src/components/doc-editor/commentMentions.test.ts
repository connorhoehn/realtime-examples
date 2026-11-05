// frontend/src/components/doc-editor/commentMentions.test.ts
//
// detectMention / insertMention. The rendering half of the old
// CommentThread.test.tsx went with CommentThreadNode to the library, which
// tests it there.

import { describe, it, expect } from 'vitest';
import { detectMention, insertMention, MENTION_INITIAL } from './commentMentions';
import type { MentionUser } from '../../hooks/useMentionUsers';

// ---------------------------------------------------------------------------
// detectMention / insertMention
// ---------------------------------------------------------------------------

describe('detectMention', () => {
  it('returns MENTION_INITIAL when there is no @ before the cursor', () => {
    const value = 'hello world';
    const state = detectMention(value, value.length, null);
    expect(state).toEqual(MENTION_INITIAL);
    expect(state.active).toBe(false);
  });

  it('activates when typing "@han" at start of input', () => {
    const value = '@han';
    const state = detectMention(value, value.length, null);
    expect(state.active).toBe(true);
    expect(state.query).toBe('han');
    expect(state.atIndex).toBe(0);
  });

  it('activates when @ is preceded by a space', () => {
    const value = 'hey @han';
    const state = detectMention(value, value.length, null);
    expect(state.active).toBe(true);
    expect(state.query).toBe('han');
    expect(state.atIndex).toBe(4);
  });

  it('does NOT activate when @ is preceded by a non-space character', () => {
    const value = 'foo@han';
    const state = detectMention(value, value.length, null);
    expect(state.active).toBe(false);
  });

  it('deactivates when a space follows the @', () => {
    const value = '@han typing';
    // cursor at end — walking back hits a space before reaching @
    const state = detectMention(value, value.length, null);
    expect(state.active).toBe(false);
  });

  it('captures an empty query right after @ is typed', () => {
    const value = '@';
    const state = detectMention(value, 1, null);
    expect(state.active).toBe(true);
    expect(state.query).toBe('');
    expect(state.atIndex).toBe(0);
  });
});

describe('insertMention', () => {
  const user: MentionUser = {
    userId: 'u1',
    displayName: 'Hank Anderson',
    color: '#3b82f6',
    online: true,
    type: 'user',
  };

  it('replaces the partial "@han" with the full display name and a trailing space', () => {
    const value = '@han';
    const mention = { active: true, query: 'han', position: { top: 0, left: 0 }, atIndex: 0 };
    const { newValue, newCursor } = insertMention(value, mention, user);
    expect(newValue).toBe('@Hank Anderson ');
    expect(newCursor).toBe('@Hank Anderson '.length);
  });

  it('preserves surrounding text on both sides', () => {
    const value = 'hey @han how are you';
    const mention = { active: true, query: 'han', position: { top: 0, left: 0 }, atIndex: 4 };
    const { newValue, newCursor } = insertMention(value, mention, user);
    expect(newValue).toBe('hey @Hank Anderson  how are you');
    // cursor lands after the inserted "@Hank Anderson " portion
    expect(newCursor).toBe('hey @Hank Anderson '.length);
  });

  it('works with an empty query (just "@" typed)', () => {
    const value = '@';
    const mention = { active: true, query: '', position: { top: 0, left: 0 }, atIndex: 0 };
    const { newValue } = insertMention(value, mention, user);
    expect(newValue).toBe('@Hank Anderson ');
  });
});
