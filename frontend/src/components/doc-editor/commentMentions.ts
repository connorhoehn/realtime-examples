// frontend/src/components/doc-editor/commentMentions.ts
//
// @mention detection for SectionComments' top-level comment box.
//
// The threaded comment rendering that used to live beside this
// (CommentThread.tsx: CommentThreadNode, countAllComments, getInitials,
// relativeTime, renderCommentText) is the library's now —
// `@connorhoehn/ui-components/doc-editor` exports a superset of it. The
// library keeps these two helpers internal, so the one local caller keeps
// its own copy.

import type { MentionUser } from '../../hooks/useMentionUsers';

export interface MentionState {
  active: boolean;
  query: string;
  position: { top: number; left: number };
  /** Character index in the textarea where the `@` was typed */
  atIndex: number;
}

export const MENTION_INITIAL: MentionState = {
  active: false,
  query: '',
  position: { top: 0, left: 0 },
  atIndex: -1,
};

/**
 * Given the current textarea value and selectionStart, determine
 * whether we are in an @mention context.  Returns updated MentionState.
 */
export function detectMention(
  value: string,
  cursorPos: number,
  textareaEl: HTMLTextAreaElement | null,
): MentionState {
  // Walk backwards from cursor to find un-spaced `@`
  let i = cursorPos - 1;
  while (i >= 0 && value[i] !== '@' && value[i] !== ' ' && value[i] !== '\n') {
    i--;
  }
  if (i < 0 || value[i] !== '@') {
    return MENTION_INITIAL;
  }
  // `@` must be at start of string or preceded by whitespace / newline
  if (i > 0 && value[i - 1] !== ' ' && value[i - 1] !== '\n') {
    return MENTION_INITIAL;
  }
  const query = value.slice(i + 1, cursorPos);
  // Position dropdown below the textarea using viewport-absolute coords
  // so the portal-rendered MentionDropdown (position: fixed) aligns correctly.
  const rect = textareaEl?.getBoundingClientRect();
  const position = rect
    ? { top: rect.bottom + 4, left: rect.left }
    : { top: 28, left: 0 };
  return { active: true, query, position, atIndex: i };
}

/**
 * Insert a mention into the textarea value, replacing `@query` with
 * `@DisplayName `.  Returns the new value and new cursor position.
 */
export function insertMention(
  value: string,
  mention: MentionState,
  user: MentionUser,
): { newValue: string; newCursor: number } {
  const before = value.slice(0, mention.atIndex);
  const after = value.slice(mention.atIndex + 1 + mention.query.length); // skip @+query
  const insert = `@${user.displayName} `;
  return {
    newValue: before + insert + after,
    newCursor: before.length + insert.length,
  };
}
