// frontend/src/components/doc-editor/SectionBlock.tsx
//
// Renders a single document section with header, rich-text editor, and task list.
// Includes presence-aware left border, avatar stack, and focus glow.
//
// Styling: `Card`/`IconButton`/`Chip`/`Inline` composites from
// ui-components, Tailwind v4 token classes everywhere else — no inline
// `style={{...}}`. Two things worth flagging:
//
//  - The participant avatar stack used to be a hand-rolled gradient-circle
//    component (`AvatarStack`) reimplementing overlap, a "+N" overflow
//    badge, and a green online dot — all of which `PresenceAvatars`
//    already does, including the online dot and overflow chip, so it
//    replaces `AvatarStack`/`getInitials`/`darkenHex` outright rather than
//    being migrated in place.
//  - The presence-left-border color and the tiny comment-presence dots are
//    genuinely dynamic per-participant CRDT colors with no token
//    equivalent, so — matching the precedent in CommentThread.tsx
//    (591fcfe1) — they go through a CSS custom property set via `style`,
//    read back by an arbitrary-value Tailwind class, never a literal
//    color in a class string.
//
// The five section-type badge colors (summary/tasks/decisions/notes/
// custom) map cleanly onto the library's semantic Tone scale (including
// the `purple` alias for summary's violet), unlike ReaderSectionCard's
// badge set (3bce8b72), which needed literal hex because one of its
// colors (pink) has no Tone match.

import { useState, type CSSProperties } from 'react';
import type { XmlFragment } from 'yjs';
import * as Y from 'yjs';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  Card,
  Chip,
  IconButton,
  Inline,
  Input,
  PresenceAvatars,
} from '@connorhoehn/ui-components/shared';
import type { Section, TaskItem, Participant } from '../../types/document';
import { type CollaborationProvider } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { getFieldType, getRenderer } from '../../renderers';
import DefaultRenderer from '../../renderers/default/DefaultRenderer';
import type { CommentThread } from '../../types/document';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface SectionBlockProps {
  section: Section;
  fragment: XmlFragment | null;
  ydoc: Y.Doc;
  provider: CollaborationProvider | null;
  user: { name: string; color: string };
  editable: boolean;
  onUpdateSection: (patch: Partial<Section>) => void;
  onAddItem: (item: Omit<TaskItem, 'id'>) => void;
  onUpdateItem: (itemId: string, patch: Partial<TaskItem>) => void;
  onRemoveItem: (itemId: string) => void;
  participants?: Participant[];
  onFocus?: () => void;
  isFocused?: boolean;
  comments?: CommentThread[];
  onAddComment?: (text: string, parentCommentId?: string | null) => void;
  onResolveThread?: (commentId: string) => void;
  onUnresolveThread?: (commentId: string) => void;
  /** Merge-safe awareness updater for Tiptap cursor info. */
  onUpdateCursorInfo?: (name: string, color: string) => void;
  /** Number of comments for this section (used for badge on comment icon). */
  commentCount?: number;
  /** Called when the user clicks the comment icon to open the sidebar. */
  onOpenComments?: (sectionId: string) => void;
  /** Participants who currently have comments open for this section. */
  commentPresence?: Participant[];
}

const TYPE_TONE: Record<Section['type'], 'purple' | 'info' | 'warning' | 'neutral' | 'success'> = {
  summary: 'purple',
  tasks: 'info',
  decisions: 'warning',
  notes: 'neutral',
  custom: 'success',
};

/**
 * What the chip says.
 *
 * `section.type` is the legacy five-value union — summary / tasks / decisions /
 * notes / custom — and the template writer sets it to `notes` for every field
 * that is not tasks or decisions. So a Severity field typed `text`, an issue
 * date typed `date` and an amount typed `number` all wore a chip reading
 * "notes", directly above a control that is plainly none of those. The real
 * kind is `sectionType`, which is what picks the renderer two hundred lines
 * below; the chip just was not reading it.
 *
 * Falls back to `type` when a section carries no `sectionType` — legacy
 * documents, and the two kinds where the union IS the answer.
 *
 * The label comes from the field-type DEFINITION where one is registered —
 * "Date", "Number", "Rich Text" — so the chip says what the type calls itself
 * rather than what its key happens to spell. Humanising the key is the
 * fallback, for a user-defined type whose definition this build has never
 * seen.
 */
function sectionTypeLabel(section: Section): string {
  const kind = section.sectionType ?? section.type;
  if (!kind) return section.type;
  return getFieldType(kind)?.label
    ?? kind.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/* ---- component ---------------------------------------------------------- */

/**
 * @deprecated Part of the legacy SECTIONED document editor, deprecated
 * 2026-09-22. New documents are pages (`CanvasDocumentPane` /
 * `CanvasDocumentView`). Kept so existing sectioned documents still open until
 * they are converted — see
 * docs/design/documents-editor-handoff/DEPRECATION-sectioned-documents.md.
 */
export default function SectionBlock({
  section,
  fragment,
  ydoc,
  provider,
  user,
  editable,
  onUpdateSection,
  onAddItem,
  onUpdateItem,
  onRemoveItem,
  participants,
  onFocus,
  isFocused,
  comments,
  onUpdateCursorInfo,
  commentCount = 0,
  onOpenComments,
  commentPresence,
}: SectionBlockProps) {
  const [collapsed, setCollapsed] = useState(section.collapsed);

  const toggleCollapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    onUpdateSection({ collapsed: next });
  };

  const Renderer = getRenderer(section.sectionType ?? section.type, 'editor') ?? DefaultRenderer;

  // Presence-aware left border: pick first participant's color or none
  const hasPresence = !!participants && participants.length > 0;
  const presenceBorderColor = hasPresence ? (participants![0].color || 'var(--color-info)') : undefined;
  const presenceVars = presenceBorderColor
    ? ({ '--section-presence': presenceBorderColor } as CSSProperties)
    : undefined;

  const presenceUsers = (participants ?? []).map((p) => ({
    id: p.clientId,
    name: p.displayName,
    color: p.color,
    online: true,
    idle: p.idle,
    mode: p.mode,
  }));

  return (
    <Card
      id={`section-${section.id}`}
      data-testid={`section-block-${section.id}`}
      padding="none"
      style={presenceVars}
      className={cn(
        'relative mb-4 transition-[border-color,box-shadow] duration-300',
        hasPresence ? 'border-l-[3px] border-l-[color:var(--section-presence)]' : 'border-l border-l-border',
        isFocused && 'ring-2 ring-info/30',
      )}
      onClickCapture={onFocus}
      onFocusCapture={onFocus}
    >
      {/* Comment icon button — top-right of section card */}
      {onOpenComments && (
        <div className="absolute right-[-52px] top-1/2 z-[1] -translate-y-1/2">
          <IconButton
            aria-label="Open comments"
            title="Open comments"
            variant="ghost"
            size="lg"
            className="rounded-full border border-border bg-surface opacity-40 shadow-sm transition-opacity duration-150 hover:opacity-90"
            onClick={(e) => {
              e.stopPropagation();
              onOpenComments(section.id);
            }}
            icon={
              <span aria-hidden="true" className="pointer-events-none text-xl leading-none">
                💬
              </span>
            }
          />
          {/* Badge count */}
          {commentCount > 0 && (
            <Chip
              tone="info"
              solid
              size="xs"
              mono
              className="absolute -right-1 -top-1 min-w-[18px] justify-center rounded-full px-1"
            >
              {commentCount}
            </Chip>
          )}
          {/* Presence dots for users with comments open */}
          {commentPresence && commentPresence.length > 0 && (
            <span className="absolute -left-1 top-1/2 flex -translate-y-1/2 flex-col gap-0.5">
              {commentPresence.slice(0, 3).map((p) => (
                <span
                  key={p.clientId}
                  title={p.displayName}
                  style={{ '--dot-color': p.color || 'var(--color-info)' } as CSSProperties}
                  className="block h-2 w-2 rounded-full border border-surface bg-[color:var(--dot-color)]"
                />
              ))}
            </span>
          )}
        </div>
      )}

      <Inline
        gap="sm"
        align="center"
        wrap={false}
        className="border-b border-border bg-surface-panel px-3.5 py-2.5"
      >
        <IconButton
          aria-label={collapsed ? 'Expand section' : 'Collapse section'}
          title={collapsed ? 'Expand section' : 'Collapse section'}
          variant="ghost"
          size="sm"
          onClick={toggleCollapse}
          className={cn('shrink-0 transition-transform duration-200', collapsed ? '-rotate-90' : 'rotate-0')}
          icon={
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          }
        />

        <Input
          type="text"
          size="sm"
          aria-label="Section title"
          value={section.title}
          onChange={(e) => onUpdateSection({ title: e.target.value })}
          readOnly={!editable}
          className="flex-1 cursor-text border-transparent bg-transparent px-1.5 py-0.5 text-[15px] font-semibold text-text-primary shadow-none focus:border-info"
        />

        <Chip tone={TYPE_TONE[section.type]} solid size="xs" className="shrink-0 capitalize">
          {sectionTypeLabel(section)}
        </Chip>

        <PresenceAvatars users={presenceUsers} maxVisible={3} size={24} className="ml-auto shrink-0" />
      </Inline>

      {!collapsed && (
        <div className="p-3.5">
          <Renderer
            section={section}
            viewMode="editor"
            editable={editable}
            fragment={fragment}
            ydoc={ydoc}
            provider={provider}
            user={user}
            onUpdateSection={onUpdateSection}
            onAddItem={onAddItem}
            onUpdateItem={onUpdateItem}
            onRemoveItem={onRemoveItem}
            participants={participants}
            onUpdateCursorInfo={onUpdateCursorInfo}
            comments={comments}
            commentCount={commentCount}
            onOpenComments={onOpenComments}
          />
        </div>
      )}
    </Card>
  );
}
