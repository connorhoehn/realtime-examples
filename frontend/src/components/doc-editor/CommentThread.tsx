// frontend/src/components/doc-editor/CommentThread.tsx
//
// Shared presentational layer for threaded comment rendering.
// Extracted from SectionComments so any caller that wants to render
// a threaded conversation (Reddit-style nested replies, mentions,
// resolve/unresolve) can compose this without reimplementing the UI.
//
// The component is data-source-agnostic: it takes a CommentThread tree
// (from `types/document`) plus handler callbacks; it does not fetch or
// mutate anything on its own.
//
// Styling: `Avatar`/`Button`/`StatusPill`/`Textarea`/`Inline` composites
// from ui-components, Tailwind v4 token classes everywhere else — no
// inline `style={{...}}`. Two dynamic values have no token equivalent
// (the per-participant CRDT `comment.color`, and the hover-vs-depth
// left-border color), so those go through CSS custom properties set via
// `style` on a `--comment-*` variable, read back by an arbitrary-value
// Tailwind class — never a literal color in a class string.
//
// `Avatar` takes a flat `color`, not a gradient — the original circles
// used `linear-gradient(135deg, color, colorDD)`; this migration flattens
// that to the solid `comment.color`, matching the precedent set by the
// ReviewMode/ReaderSectionCard migrations (2a43e3a9, 3bce8b72), which made
// the same trade for their avatar circles.
//
// The resolved-thread banner (collapsed and expanded) was two copies of
// the same markup with only the click handler and trailing hint text
// differing; factored into `ResolvedBanner` below rather than carried
// over as duplicated JSX.

import { useState, useRef, useCallback, type CSSProperties } from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Avatar, Button, StatusPill, Textarea } from '@connorhoehn/ui-components';
import type { CommentThread } from '../../types/document';
import { MentionDropdown } from './MentionDropdown';
import type { MentionDropdownHandle } from './MentionDropdown';
import type { MentionUser } from '../../hooks/useMentionUsers';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Small display helpers — shared by all thread-rendering callers
// ---------------------------------------------------------------------------

export function getInitials(name: string): string {
  return name
    .split(' ')
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

export function relativeTime(iso: string): string {
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const seconds = Math.floor(diff / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  } catch {
    return '';
  }
}

export function countAllComments(threads: CommentThread[]): number {
  let total = 0;
  for (const t of threads) {
    total += 1 + countAllComments(t.replies);
  }
  return total;
}

/** Render comment text with styled @mention spans. */
export function renderCommentText(text: string): React.ReactNode {
  const parts = text.split(/(@[A-Z][a-zA-Z]*(?:\s[A-Z][a-zA-Z]*)*)/g);
  return parts.map((part, i) =>
    part.startsWith('@') && /^@[A-Z]/.test(part) ? (
      <span key={i} className="rounded-sm bg-info-bg px-0.5 font-semibold text-info-fg">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

// ---------------------------------------------------------------------------
// Mention detection — shared logic for any textarea with @mention support
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// ResolvedBanner — the collapsed/expanded resolved-thread row. Same markup,
// two states: click toggles between them, and the trailing hint + handler
// differ.
// ---------------------------------------------------------------------------

interface ResolvedBannerProps {
  resolvedBy?: string;
  resolvedAt?: string;
  expanded: boolean;
  onToggle: () => void;
  onUnresolve?: () => void;
}

function ResolvedBanner({ resolvedBy, resolvedAt, expanded, onToggle, onUnresolve }: ResolvedBannerProps) {
  return (
    <div
      className="mb-1 flex cursor-pointer items-center justify-between rounded border-l-[3px] border-success bg-success-bg px-3 py-2"
      onClick={onToggle}
    >
      <div className="flex items-center gap-1.5">
        <StatusPill state="success" size="sm" label={`Resolved by ${resolvedBy}`} />
        {resolvedAt && <span className="text-[11px] text-success-fg/70">{relativeTime(resolvedAt)}</span>}
        <span className="ml-1 text-[11px] text-text-tertiary">
          — click to {expanded ? 'collapse' : 'expand'}
        </span>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={(e) => {
          e.stopPropagation();
          onUnresolve?.();
        }}
      >
        Reopen
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CommentThreadNode — recursive presentational component for a single
// comment + its replies. Pure UI: accepts the thread node and callbacks.
// ---------------------------------------------------------------------------

export interface CommentThreadNodeProps {
  comment: CommentThread;
  depth: number;
  onReply: (parentId: string, text: string) => void;
  mentionUsers: MentionUser[];
  onResolveThread?: (commentId: string) => void;
  onUnresolveThread?: (commentId: string) => void;
}

function CommentThreadNode({
  comment,
  depth,
  onReply,
  mentionUsers,
  onResolveThread,
  onUnresolveThread,
}: CommentThreadNodeProps) {
  const [showReplyForm, setShowReplyForm] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [hovered, setHovered] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionRef = useRef<MentionDropdownHandle>(null);
  const [mention, setMention] = useState<MentionState>(MENTION_INITIAL);
  const [resolvedExpanded, setResolvedExpanded] = useState(false);

  const isResolved = depth === 0 && !!comment.resolved;
  const cappedDepth = Math.min(depth, 5);

  const handleSubmitReply = () => {
    if (mention.active) return; // don't submit while picking a mention
    const trimmed = replyText.trim();
    if (!trimmed) return;
    onReply(comment.id, trimmed);
    setReplyText('');
    setShowReplyForm(false);
    setMention(MENTION_INITIAL);
  };

  const handleReplyChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setReplyText(val);
    const cursor = e.target.selectionStart ?? val.length;
    const next = detectMention(val, cursor, textareaRef.current);
    setMention(next);
  };

  const handleMentionSelect = useCallback(
    (user: MentionUser) => {
      const { newValue, newCursor } = insertMention(replyText, mention, user);
      setReplyText(newValue);
      setMention(MENTION_INITIAL);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(newCursor, newCursor);
        }
      });
    },
    [replyText, mention],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Forward to mention dropdown first
    if (mention.active && mentionRef.current) {
      const consumed = mentionRef.current.handleKeyDown(e);
      if (consumed) return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmitReply();
    }
    if (e.key === 'Escape') {
      setShowReplyForm(false);
    }
  };

  // Left-edge accent: the comment's CRDT color on hover, a depth-based
  // neutral token otherwise. Both are dynamic (per-participant / per-depth),
  // so this goes through a CSS custom property rather than a literal-color
  // class.
  const defaultBorderVar = depth === 0 ? 'var(--color-border)' : 'var(--color-border-emphasis)';
  const borderVars = { '--comment-border': hovered ? comment.color : defaultBorderVar } as CSSProperties;

  // Resolved banner (shown for resolved root threads)
  if (isResolved && !resolvedExpanded) {
    return (
      <div className={cappedDepth > 0 ? 'ml-5' : 'ml-0'}>
        <ResolvedBanner
          resolvedBy={comment.resolvedBy}
          resolvedAt={comment.resolvedAt}
          expanded={false}
          onToggle={() => setResolvedExpanded(true)}
          onUnresolve={() => onUnresolveThread?.(comment.id)}
        />
      </div>
    );
  }

  return (
    <div className={cn(cappedDepth > 0 ? 'ml-5' : 'ml-0', isResolved && 'opacity-60')}>
      {/* Resolved banner (expanded) */}
      {isResolved && resolvedExpanded && (
        <ResolvedBanner
          resolvedBy={comment.resolvedBy}
          resolvedAt={comment.resolvedAt}
          expanded={true}
          onToggle={() => setResolvedExpanded(false)}
          onUnresolve={() => onUnresolveThread?.(comment.id)}
        />
      )}

      {/* Comment card */}
      <div
        className="mb-1 border-l-[3px] border-l-[color:var(--comment-border)] px-3 py-2 transition-colors duration-200"
        style={borderVars}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {/* Avatar + name + time */}
        <div className="mb-1 flex items-center gap-1.5">
          <Avatar name={comment.displayName} color={comment.color} size={24} className="text-[10px]" />
          <span className="text-[13px] font-semibold text-text-primary">{comment.displayName}</span>
          <span className="text-[11px] text-text-tertiary">{relativeTime(comment.timestamp)}</span>
        </div>

        {/* Comment text — with styled @mentions */}
        <div className="whitespace-pre-wrap pl-[30px] text-[13px] leading-normal text-text-secondary">
          {renderCommentText(comment.text)}
        </div>

        {/* Reply + Resolve buttons */}
        <div className="mt-1 flex gap-2 pl-[30px]">
          <button
            type="button"
            onClick={() => {
              setShowReplyForm(!showReplyForm);
              if (!showReplyForm) {
                setTimeout(() => textareaRef.current?.focus(), 50);
              }
            }}
            className="cursor-pointer border-none bg-transparent p-0 py-0.5 font-[inherit] text-xs text-text-secondary"
          >
            Reply
          </button>
          {depth === 0 && !isResolved && onResolveThread && (
            <button
              type="button"
              onClick={() => onResolveThread(comment.id)}
              className="cursor-pointer border-none bg-transparent p-0 py-0.5 font-[inherit] text-xs text-text-secondary"
            >
              {'✔'} Resolve
            </button>
          )}
        </div>

        {/* Inline reply form — slides down */}
        {showReplyForm && (
          <div className="mt-2 animate-[sectionCommentsSlideDown_0.2s_ease-out] overflow-hidden pl-[30px]">
            <div className="relative">
              <Textarea
                ref={textareaRef}
                value={replyText}
                onChange={handleReplyChange}
                onKeyDown={handleKeyDown}
                placeholder="Write a reply... (type @ to mention)"
                rows={2}
                className="bg-surface"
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
            <div className="mt-1.5 flex gap-1.5">
              <Button type="button" variant="secondary" size="sm" className="border-transparent bg-info text-white hover:bg-info/90" onClick={handleSubmitReply}>
                Reply
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setShowReplyForm(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Nested replies */}
      {comment.replies.map((reply) => (
        <CommentThreadNode
          key={reply.id}
          comment={reply}
          depth={depth + 1}
          onReply={onReply}
          mentionUsers={mentionUsers}
          onResolveThread={onResolveThread}
          onUnresolveThread={onUnresolveThread}
        />
      ))}
    </div>
  );
}

export default CommentThreadNode;
