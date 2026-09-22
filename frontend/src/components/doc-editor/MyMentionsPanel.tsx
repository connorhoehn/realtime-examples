// frontend/src/components/doc-editor/MyMentionsPanel.tsx
//
// Slide-out sidebar showing the current user's @mentions and assigned tasks.

import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Avatar,
  Button,
  Chip,
  Drawer,
  EmptyState,
  Inline,
  Stack,
  StatusDot,
  Tabs,
  type ChipTone,
  type TabItem,
} from '@connorhoehn/ui-components';
import type { MyItem, MentionItem, TaskAssignment } from '../../hooks/useMyMentionsAndTasks';
import { Panel, PanelHeader, PanelBody } from '../ui/Panel';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface MyMentionsPanelProps {
  /**
   * Render INSIDE the layout rather than as a fixed drawer over it.
   *
   * The floating form is `position: fixed`, full viewport height, portalled to
   * document.body — so it covered the document rather than sitting beside it,
   * and in an embedded context it would cover the host's chrome too. Docked,
   * it takes the surface it is placed in (the canvas margin, beside the page
   * it describes) and the layout reflows around it like any other column.
   */
  docked?: boolean;
  items: MyItem[];
  /**
   * Jump to the item in the document.
   *
   * `commentId` is not optional decoration — it is the ONLY landmark a canvas
   * has. A page-shaped document files its comments under an empty section id
   * (they are anchored to a text range instead), so passing the section id
   * alone meant every row here was inert on every page document.
   */
  onNavigateToSection: (sectionId: string, commentId?: string) => void;
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatRelativeTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.now() - new Date(isoOrMs).getTime();
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days !== 1 ? 's' : ''} ago`;

  const months = Math.floor(days / 30);
  return `${months} month${months !== 1 ? 's' : ''} ago`;
}

// Status/priority are free-form strings from the document model, not a fixed
// union — unrecognized values fall back the same way the old hex tables did
// (pending's amber for status, StatusDot's own neutral default for priority).
const STATUS_TONE: Record<string, ChipTone> = {
  pending: 'warning',
  acked: 'info',
  done: 'success',
  rejected: 'danger',
};

const PRIORITY_DOT_COLOR: Record<string, string> = {
  high: 'var(--color-danger)',
  medium: 'var(--color-warning)',
  low: 'var(--color-success)',
};

const FILTER_TABS: TabItem[] = [
  { id: 'all', label: 'All' },
  { id: 'mentions', label: 'Mentions' },
  { id: 'tasks', label: 'Tasks' },
];

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const ROW_CLASSNAME = 'cursor-pointer border-b border-border px-4 py-2.5 hover:bg-surface-hover';

function MentionRow({
  item,
  onClick,
  onDismiss,
}: {
  item: MentionItem;
  onClick: () => void;
  onDismiss: () => void;
}) {
  return (
    <Inline gap="sm" align="start" className={ROW_CLASSNAME} onClick={onClick}>
      <Avatar name={item.authorName} color={item.authorColor} size={28} />
      <Stack gap="none" className="min-w-0 flex-1">
        <div className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-text-primary">
          {item.commentText}
        </div>
        {/* A canvas document has no sections, so this is empty for most
            documents now — and an empty label is a blank line of dead space
            above every row, not a subtle omission. */}
        {item.sectionTitle && (
          <div className="mt-0.5 text-[11px] text-text-tertiary">{item.sectionTitle}</div>
        )}
      </Stack>
      <div className="mt-0.5 shrink-0 text-[11px] text-text-tertiary">
        {formatRelativeTime(item.timestamp)}
      </div>
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={(e) => { e.stopPropagation(); onDismiss(); }}
        aria-label="Dismiss mention"
      >
        x
      </Button>
    </Inline>
  );
}

function TaskRow({
  item,
  onClick,
  onDismiss,
}: {
  item: TaskAssignment;
  onClick: () => void;
  onDismiss: () => void;
}) {
  return (
    <Inline gap="sm" align="start" className={ROW_CLASSNAME} onClick={onClick}>
      <StatusDot color={PRIORITY_DOT_COLOR[item.priority]} size="sm" className="mt-1" />
      <Stack gap="none" className="min-w-0 flex-1">
        <div className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-text-primary">
          {item.taskText}
          <Chip tone={STATUS_TONE[item.status] ?? 'warning'} size="xs" className="ml-1.5">
            {item.status}
          </Chip>
        </div>
        {/* A canvas document has no sections, so this is empty for most
            documents now — and an empty label is a blank line of dead space
            above every row, not a subtle omission. */}
        {item.sectionTitle && (
          <div className="mt-0.5 text-[11px] text-text-tertiary">{item.sectionTitle}</div>
        )}
      </Stack>
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={(e) => { e.stopPropagation(); onDismiss(); }}
        aria-label="Dismiss task"
      >
        x
      </Button>
    </Inline>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type FilterTab = 'all' | 'mentions' | 'tasks';

export default function MyMentionsPanel({
  items,
  onNavigateToSection,
  onClose,
  docked = false,
}: MyMentionsPanelProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<FilterTab>('all');
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  const dismissItem = (id: string) => {
    setDismissed(prev => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const clearAll = () => {
    const allIds = filtered.map(item => item.kind === 'mention' ? item.commentId : item.itemId);
    setDismissed(prev => {
      const next = new Set(prev);
      allIds.forEach(id => next.add(id));
      return next;
    });
  };

  const filtered = items.filter((item) => {
    const id = item.kind === 'mention' ? item.commentId : item.itemId;
    if (dismissed.has(id)) return false;
    if (filter === 'all') return true;
    if (filter === 'mentions') return item.kind === 'mention';
    return item.kind === 'task';
  });

  const body = (
    <>
      <PanelHeader
        title="My Mentions &amp; Tasks"
        onClose={onClose}
        actions={
          <>
            {/*
              The way out of this document.

              This panel is, by construction, the answer to "what in THIS page
              concerns me" — it is handed the open document's sections and
              comments and can see nothing else. That is the right scope for a
              margin panel and the wrong scope for the question people
              actually have, which is "what needs me anywhere". Without this
              link the cross-document inbox is reachable only by typing its
              URL: the documents sub-nav is owned by AppLayout, so a nav entry
              has to be added there.
            */}
            <Button variant="secondary" size="sm" onClick={() => navigate('/documents/inbox')}>
              All my items
            </Button>
            {filtered.length > 0 ? (
              <Button variant="secondary" size="sm" onClick={clearAll}>
                Clear all
              </Button>
            ) : null}
          </>
        }
      />

      {/* Filter tabs */}
      <Tabs
        items={FILTER_TABS}
        value={filter}
        onValueChange={(id) => setFilter(id as FilterTab)}
        variant="underline"
        stretch
        aria-label="Filter mentions and tasks"
      />

      {/* Item list */}
      <PanelBody padding="0.5rem 0">
        {filtered.length === 0 && (
          <EmptyState title="No mentions or tasks for you" density="compact" />
        )}

        {filtered.map((item) =>
          item.kind === 'mention' ? (
            <MentionRow
              key={item.commentId}
              item={item}
              onClick={() => onNavigateToSection(item.sectionId, item.commentId)}
              onDismiss={() => dismissItem(item.commentId)}
            />
          ) : (
            <TaskRow
              key={item.itemId}
              item={item}
              onClick={() => onNavigateToSection(item.sectionId)}
              onDismiss={() => dismissItem(item.itemId)}
            />
          ),
        )}
      </PanelBody>
    </>
  );

  // Docked: `Drawer docked` (2.352.0) — the library's own inline panel shell,
  // with no portal, no backdrop and no focus trap, so the column it is placed
  // in owns the surface and the panel cannot escape the layout it belongs to.
  // No `title`/`actions`, which is what keeps it a bare width shell: `body`
  // brings its own PanelHeader, and a second close button above it would be a
  // competing header. `bodyClassName` drops the drawer's own padding (the
  // rows are full-bleed) and `className` drops its left border, which the
  // margin column already draws.
  //
  // The FLOATING branch is still the local `Panel`. The library's floating
  // Drawer always draws that header — the `hasHeader` guard is on the docked
  // branch only — so adopting it here would put a second close button above
  // this panel's own, and it would add a backdrop, a focus trap and
  // `role="dialog"` that this side panel deliberately does not have.
  // e2e/sidebar-panels.spec.ts also keys on Panel's fixed div and its
  // `aria-label="Close panel"`, which Drawer renders as "Close".
  return docked ? (
    <Drawer
      docked
      open
      onClose={onClose}
      data-testid="my-items-docked"
      className="border-l-0 bg-transparent"
      bodyClassName="p-0"
    >
      {body}
    </Drawer>
  ) : (
    <Panel width={340}>{body}</Panel>
  );
}
