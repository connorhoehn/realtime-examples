// frontend/src/components/doc-editor/SectionComments.tsx
//
// Section-scoped comment panel. The per-comment threaded rendering
// (mentions, nested replies, resolve/unresolve UX) lives in
// the library's `CommentThreadNode` — this file composes it alongside the top-level
// draft input, sort toggle, empty-state copy, and expand/collapse chrome.
//
// Styling: `Button`/`Chip`/`Inline`/`Textarea` composites from
// ui-components, Tailwind v4 token classes everywhere else — no inline
// `style={{...}}`. `CommentThreadPanel` (the library's own comment
// component) does not fit: it owns its own data fetching over
// `idToken`/`roomId`/`postId`, where this panel is handed an already-
// assembled `CommentThread[]` tree and pure callbacks — a different
// shape entirely, not a styling choice. `InlinePanel` was also
// considered for the expanded container and rejected: it renders
// `h-full w-full flex-col border-l` (a full-bleed sidebar panel with
// only a left rule), not this panel's auto-height, all-sides-bordered,
// rounded box — using it would change the rendered layout, so the
// container stays a plain `div` with token classes, matching the
// precedent set by ReaderSectionCard's migration (3bce8b72) for shapes
// the library has no matching composite for.
//
// The slide-down `@keyframes sectionCommentsSlideDown` used to be
// injected by a `<style>` tag rendered here on every mount; it is now a
// single global declaration in `src/index.css` (CommentThread.tsx's
// reply-form animation already depends on this same keyframe name via
// an arbitrary-value Tailwind class, so the rule has to live somewhere
// both files can reach).

import { useState, useRef, useCallback } from 'react';
import { Button, Chip, Inline, Textarea } from '@connorhoehn/ui-components/shared';
import type { CommentThread, Participant } from '../../types/document';
import { MentionDropdown } from './MentionDropdown';
import type { MentionDropdownHandle } from './MentionDropdown';
import { useMentionUsers } from '../../hooks/useMentionUsers';
import type { MentionUser } from '../../hooks/useMentionUsers';
import { CommentThreadNode, countAllComments } from '@connorhoehn/ui-components/doc-editor';
import {
  MENTION_INITIAL,
  detectMention,
  insertMention,
  type MentionState,
} from './commentMentions';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface SectionCommentsProps {
  comments: CommentThread[];
  onAddComment: (text: string, parentCommentId?: string | null) => void;
  participants?: Participant[];
  onResolveThread?: (commentId: string) => void;
  onUnresolveThread?: (commentId: string) => void;
}

// ---------------------------------------------------------------------------
// SectionComments — top-level component
// ---------------------------------------------------------------------------

export default function SectionComments({
  comments,
  onAddComment,
  participants = [],
  onResolveThread,
  onUnresolveThread,
}: SectionCommentsProps) {
  const [expanded, setExpanded] = useState(true);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mentionRef = useRef<MentionDropdownHandle>(null);
  const [mention, setMention] = useState<MentionState>(MENTION_INITIAL);

  const mentionUsers = useMentionUsers(participants);
  const totalCount = countAllComments(comments);
  const [sortNewest, setSortNewest] = useState(true);

  // Sort: resolved to bottom, then by time (newest or oldest first)
  const sortedComments = [...comments].sort((a, b) => {
    if (a.resolved && !b.resolved) return 1;
    if (!a.resolved && b.resolved) return -1;
    const timeA = new Date(a.timestamp).getTime();
    const timeB = new Date(b.timestamp).getTime();
    return sortNewest ? timeB - timeA : timeA - timeB;
  });

  const handlePost = () => {
    if (mention.active) return; // don't submit while picking a mention
    const trimmed = draft.trim();
    if (!trimmed) return;
    onAddComment(trimmed, null);
    setDraft('');
    setMention(MENTION_INITIAL);
  };

  const handleDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setDraft(val);
    const cursor = e.target.selectionStart ?? val.length;
    const next = detectMention(val, cursor, inputRef.current);
    setMention(next);
  };

  const handleMentionSelect = useCallback(
    (user: MentionUser) => {
      const { newValue, newCursor } = insertMention(draft, mention, user);
      setDraft(newValue);
      setMention(MENTION_INITIAL);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(newCursor, newCursor);
        }
      });
    },
    [draft, mention],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Forward to mention dropdown first
    if (mention.active && mentionRef.current) {
      const consumed = mentionRef.current.handleKeyDown(e);
      if (consumed) return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handlePost();
    }
  };

  const handleReply = (parentId: string, text: string) => {
    onAddComment(text, parentId);
  };

  return (
    <div>
      {/* Toggle button */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-2.5"
        data-testid="section-comments-toggle"
        onClick={() => {
          setExpanded((v) => !v);
          if (!expanded) {
            setTimeout(() => inputRef.current?.focus(), 100);
          }
        }}
      >
        <Inline gap="xs" align="center" wrap={false}>
          <span aria-hidden="true">{expanded ? '▼' : '▶'}</span>
          <span>Comments</span>
          {totalCount > 0 && (
            <Chip tone="info" size="xs" mono>
              {totalCount}
            </Chip>
          )}
        </Inline>
      </Button>

      {/* Expanded thread container */}
      {expanded && (
        <div className="mt-2 overflow-hidden rounded-lg border border-border bg-surface-panel animate-[sectionCommentsSlideDown_0.2s_ease-out]">
          {/* New comment input at top */}
          <Inline
            gap="sm"
            align="start"
            wrap={false}
            className="border-b border-border bg-surface p-2.5"
          >
            <div className="relative flex-1">
              <Textarea
                ref={inputRef}
                value={draft}
                onChange={handleDraftChange}
                onKeyDown={handleKeyDown}
                placeholder="Add a comment... (type @ to mention)"
                rows={2}
                className="min-h-[48px] resize-y bg-surface"
              />
              {mention.active && (
                <MentionDropdown
                  ref={mentionRef}
                  query={mention.query}
                  users={mentionUsers}
                  position={mention.position}
                  onSelect={handleMentionSelect}
                  onDismiss={() => setMention(MENTION_INITIAL)}
                />
              )}
            </div>
            <Button type="button" variant="info" size="sm" className="shrink-0 self-end" onClick={handlePost}>
              Post
            </Button>
          </Inline>

          {/* Sort control + comment threads */}
          {comments.length > 1 && (
            <div className="flex justify-end border-b border-border-subtle px-3 pt-1">
              <Button type="button" variant="link" size="sm" onClick={() => setSortNewest((v) => !v)}>
                {sortNewest ? '↓ Newest first' : '↑ Oldest first'}
              </Button>
            </div>
          )}
          <div className="max-h-[420px] overflow-y-auto px-3 py-2">
            {comments.length === 0 && (
              <div className="p-3 text-center text-xs text-text-tertiary">
                No comments yet. Start the discussion!
              </div>
            )}
            {sortedComments.map((thread) => (
              <CommentThreadNode
                key={thread.id}
                comment={thread}
                depth={0}
                onReply={handleReply}
                mentionUsers={mentionUsers}
                onResolveThread={onResolveThread}
                onUnresolveThread={onUnresolveThread}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
