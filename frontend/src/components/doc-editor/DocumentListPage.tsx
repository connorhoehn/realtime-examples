// frontend/src/components/doc-editor/DocumentListPage.tsx
//
// The workspace document index.
//
// It used to be a column of tall cards — one per document, every card
// carrying a "Document" chip that said "Document" on every row. That shape
// stops working at a dozen documents: no way to find one by name, no way to
// order them, and four rows to a screen. This is the table shape instead —
// name, owner, last updated — with a search box and sortable headers, which
// is what a person arriving from Google Docs already knows how to use.
//
// ## Administering from the row
//
// Finding a document is only half of what a list is for. Until now the only
// things you could do to a document from here were open it and delete it —
// everything else, sharing included, meant opening the document, using the
// header, and coming back. That is the wrong shape for the surface where you
// manage a hundred of them.
//
// Each row carries a ⋯ menu: open in a new tab, copy link, share into any
// conversation, delete. What is deliberately NOT on it is rename, duplicate
// and change-status — all three are server mutations this page has no callback
// for, and a menu item that needs a prop the route does not pass is a menu
// item that does nothing.
//
// Selection is the bulk half. A checkbox per row plus a master in the header;
// with anything selected a bar appears offering share, copy links and delete.
// Selection is held by id and SURVIVES paging and re-sorting, because "select
// 30 across two pages, then delete" is the job. Shift-range select is missing
// on purpose: it needs the click's modifier keys, and the pinned Checkbox's
// `onChange(checked)` cannot carry them (uic 2.188.0 adds a second `modifiers`
// argument; this app is not on it yet).
//
// ## Where a failed share appears
//
// NOT on the row. The gateway's answer arrives up to ten seconds later, by
// which time the row can be off-screen, on another page, re-sorted or gone —
// an inline status on the row is a status nobody sees. So the result lands in
// two places that outlive the row: a toast, and a dismissible banner above the
// table that names the document and the destination. See `useDocumentShare`.

import { useState, useCallback, useMemo, useEffect } from 'react';
import {
  Banner,
  Button,
  Chip,
  ConfirmDialog,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  PageHeader,
  PresenceAvatars,
  SearchInput,
  SectionLabel,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  UserChip,
  VisuallyHidden,
  type ChipTone,
  type DropdownMenuSection,
  type PresenceAvatarUser,
  type PresenceMode,
} from '@connorhoehn/ui-components/shared';
// Checkbox lives in the ROOT barrel. A pass on the pipelines table looked for
// it under /shared, concluded the library had none, and hand-rolled a native
// <input type="checkbox"> styled `accent-[var(--color-accent-solid)]` — a token
// defined nowhere, so it painted with the browser default. The primitive also
// already owns `indeterminate`, which is a DOM property rather than an
// attribute and therefore cannot be set from JSX at all.
import { Checkbox } from '@connorhoehn/ui-components';
import { NewDocumentModal, type DocumentShape } from '@connorhoehn/ui-components/doc-editor';
import { identityToColor } from '../../utils/identity';
import {
  useDocumentShare,
  documentShareUrl,
  type ShareDestination,
} from '../../hooks/useDocumentShare';
import BulkMigrationDialog from './migration/BulkMigrationDialog';

// ---------------------------------------------------------------------------
// Exported types
// ---------------------------------------------------------------------------

export interface DocumentInfo {
  id: string;
  title: string;
  type: string;
  status: string;
  createdBy: string;
  /**
   * The creator's display name, when the server still has it.
   *
   * It travels on the same `documentList` frame as `createdBy` (see
   * `DocumentMetadataService._toWire`), but it lives in a per-process wire
   * sidecar rather than the store — so it is `null` for every document after
   * a gateway restart. That is why the owner cell falls back to a presence
   * name and then to the raw id: the id is recognisable, and a confidently
   * wrong name is worse than an ugly right one.
   */
  createdByName?: string | null;
  createdAt: string;
  updatedAt: string;
  icon: string;
  description?: string;
  activeCallSessionId?: string;
}

export interface PresenceInfo {
  userId: string;
  displayName: string;
  color: string;
  mode?: string;
  idle?: boolean;
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface DocumentListPageProps {
  documents: DocumentInfo[];
  presence: Record<string, PresenceInfo[]>; // documentId -> users in that doc
  onOpenDocument: (documentId: string) => void;
  onCreateDocument: (meta: {
    title: string;
    type: string;
    description?: string;
    /** Which authoring surface the document opens in. See NewDocumentModal. */
    shape?: DocumentShape;
  }) => void;
  onDeleteDocument: (documentId: string) => void;
  onJumpToUser: (documentId: string, userId: string) => void;
  /** Hide the header row (title + new button) when controlled externally */
  hideHeader?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(isoString: string): string {
  const now = Date.now();
  const then = new Date(isoString).getTime();
  if (isNaN(then)) return '';

  const diffMs = now - then;
  if (diffMs < 0) return 'just now';

  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return 'just now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;

  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

/** Absolute timestamp for the row's `title` — the relative label is lossy. */
function absoluteTime(isoString: string): string | undefined {
  const t = new Date(isoString).getTime();
  return isNaN(t) ? undefined : new Date(t).toLocaleString();
}

// Each status maps onto the ui-components semantic tone scale rather than a
// frozen pastel pair. The scale flips as a UNIT — soft tint + saturated ink in
// light, dark tint + light ink in dark — so a Draft badge reads correctly on a
// dark card instead of glowing as a pastel chip. Chip owns the tint/ink pairing
// now, so there is no way to set one without the other.
const STATUS_TONES: Record<string, ChipTone> = {
  draft: 'warning',
  review: 'info',
  final: 'success',
  archived: 'neutral',
};

type SortKey = 'title' | 'owner' | 'updated';
type SortDir = 'asc' | 'desc';

/** Which way a freshly-picked column should read first. */
const NATURAL_DIR: Record<SortKey, SortDir> = {
  title: 'asc',
  owner: 'asc',
  updated: 'desc', // newest first — nobody opens a list to find their oldest doc
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function StatusBadge({ status }: { status: string }) {
  return (
    <Chip tone={STATUS_TONES[status] ?? 'warning'} size="sm" className="capitalize">
      {status}
    </Chip>
  );
}

/**
 * Project the local `PresenceInfo` shape onto the
 * `@connorhoehn/ui-components` `PresenceAvatarUser` shape. Defaults
 * unknown/missing `mode` to `'editor'` so the pencil badge keeps
 * showing for users without an explicit mode set — preserves the
 * pre-2.31.0 hand-rolled behaviour.
 */
function toPresenceUser(u: PresenceInfo): PresenceAvatarUser {
  const allowed: PresenceMode[] = ['editor', 'reviewer', 'reader'];
  const mode = allowed.includes(u.mode as PresenceMode) ? (u.mode as PresenceMode) : 'editor';
  // Server color wins; fall back to a deterministic local hash so the avatar
  // never renders without a swatch when the wire frame omits color.
  const color = u.color || identityToColor(u.userId);
  return {
    id: u.userId,
    name: u.displayName,
    color,
    idle: u.idle,
    mode,
  };
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function DocumentListPage({
  documents,
  presence,
  onOpenDocument,
  onCreateDocument,
  onDeleteDocument,
  onJumpToUser,
  hideHeader,
}: DocumentListPageProps) {
  const [showModal, setShowModal] = useState(false);
  const [showMigration, setShowMigration] = useState(false);
  const [hoveredCard, setHoveredCard] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('updated');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // The card the × was clicked on, held until the user answers. Carrying the
  // title along rather than re-deriving it from `documents` keeps the dialog
  // showing the document the user actually aimed at even if the list re-sorts
  // or re-pages underneath the open dialog.
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  // Selection is a set of IDS, not of rows. Holding rows would lose the
  // selection on every re-sort, re-page and presence tick — and "tick 30 boxes
  // across two pages, then act on them" is the entire reason bulk exists.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  /** Non-share row feedback (copy link) — shares get their own banner. */
  const [rowNotice, setRowNotice] = useState<string | null>(null);

  const DOCS_PER_PAGE = 25;

  // Sharing rides useShareToRoom end to end; this hook only assembles the
  // destinations and moves the receipt off the row. See its header.
  const share = useDocumentShare();

  // Every display name anyone is publishing right now, from every document's
  // presence list. An owner who is not in THIS document may still be in
  // another one, and that name is better than their raw id.
  const nameByUserId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const users of Object.values(presence)) {
      for (const u of users) {
        if (u.userId && u.displayName && !map[u.userId]) map[u.userId] = u.displayName;
      }
    }
    return map;
  }, [presence]);

  const ownerName = useCallback(
    (doc: DocumentInfo) => doc.createdByName || nameByUserId[doc.createdBy] || doc.createdBy || '',
    [nameByUserId],
  );

  // The type chip earned its place only while types differ. On a workspace
  // where every document is a "Document" it was a column of the same word,
  // repeated — which is noise wearing the costume of metadata.
  const showTypeChip = useMemo(() => {
    const types = new Set(documents.map((d) => d.type).filter(Boolean));
    return types.size > 1;
  }, [documents]);

  const visibleDocs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? documents.filter((d) => (d.title || '').toLowerCase().includes(needle))
      : documents;

    const dir = sortDir === 'asc' ? 1 : -1;
    const sorted = [...filtered].sort((a, b) => {
      if (sortKey === 'title') {
        return dir * (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
      }
      if (sortKey === 'owner') {
        return dir * ownerName(a).localeCompare(ownerName(b), undefined, { sensitivity: 'base' });
      }
      // Unparseable timestamps sort to the bottom rather than shuffling the
      // list at random, which is what NaN comparisons do.
      const at = new Date(a.updatedAt).getTime();
      const bt = new Date(b.updatedAt).getTime();
      if (isNaN(at) && isNaN(bt)) return 0;
      if (isNaN(at)) return 1;
      if (isNaN(bt)) return -1;
      return dir * (at - bt);
    });
    return sorted;
  }, [documents, query, sortKey, sortDir, ownerName]);

  const totalPages = Math.max(1, Math.ceil(visibleDocs.length / DOCS_PER_PAGE));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pagedDocs = useMemo(() => {
    const start = (safeCurrentPage - 1) * DOCS_PER_PAGE;
    return visibleDocs.slice(start, start + DOCS_PER_PAGE);
  }, [visibleDocs, safeCurrentPage]);

  // Typing a query while parked on page 3 otherwise lands you on an empty
  // page of a three-result search.
  useEffect(() => {
    setCurrentPage(1);
  }, [query, sortKey, sortDir]);

  const toggleSort = useCallback((key: SortKey) => {
    setSortKey((prevKey) => {
      setSortDir((prevDir) => (prevKey === key ? (prevDir === 'asc' ? 'desc' : 'asc') : NATURAL_DIR[key]));
      return key;
    });
  }, []);

  // The × sits on a row whose own click opens the document, so the
  // stopPropagation is load-bearing in both the old and new flow.
  const handleDelete = useCallback(
    (e: React.MouseEvent, docId: string, title: string) => {
      e.stopPropagation();
      setPendingDelete({ id: docId, title });
    },
    [],
  );

  const confirmDelete = useCallback(() => {
    if (pendingDelete) onDeleteDocument(pendingDelete.id);
    setPendingDelete(null);
  }, [pendingDelete, onDeleteDocument]);

  // ---- Selection --------------------------------------------------------

  // Only ids that still exist. A document deleted by someone else while it was
  // ticked would otherwise sit in the count forever and make "3 selected"
  // disagree with the three rows you can see.
  const selectedDocs = useMemo(
    () => documents.filter((d) => selected.has(d.id)),
    [documents, selected],
  );
  const selectedCount = selectedDocs.length;

  const toggleRowSelected = useCallback((docId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  // The master box acts on the rows you can SEE — the current page of the
  // current search — and not on the whole workspace. A checkbox that silently
  // selects 400 documents you have not looked at is how bulk delete becomes a
  // disaster; the count in the bar then tells you exactly what you armed.
  const allVisibleSelected =
    pagedDocs.length > 0 && pagedDocs.every((d) => selected.has(d.id));
  const someVisibleSelected =
    !allVisibleSelected && pagedDocs.some((d) => selected.has(d.id));

  const toggleAllVisible = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (pagedDocs.every((d) => next.has(d.id))) {
        for (const d of pagedDocs) next.delete(d.id);
      } else {
        for (const d of pagedDocs) next.add(d.id);
      }
      return next;
    });
  }, [pagedDocs]);

  // Escape is the universal "never mind" for a selection. Without it the only
  // way out of selection mode is finding the Clear button.
  useEffect(() => {
    if (selectedCount === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedCount, clearSelection]);

  // ---- Row actions ------------------------------------------------------

  // A confirmation that never leaves becomes furniture and stops being read.
  useEffect(() => {
    if (!rowNotice) return;
    const t = setTimeout(() => setRowNotice(null), 4000);
    return () => clearTimeout(t);
  }, [rowNotice]);

  const copyLinks = useCallback((docs: DocumentInfo[]) => {
    const text = docs.map((d) => documentShareUrl(d.id)).join('\n');
    const said = docs.length === 1 ? 'Link copied' : `${docs.length} links copied`;
    // `navigator.clipboard` is absent over plain http and in jsdom, and a
    // rejected write is the browser refusing permission. Both are silent
    // failures otherwise — the user clicks Copy link and pastes the last thing
    // they copied an hour ago.
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip?.writeText) {
      setRowNotice('This browser would not give the page clipboard access.');
      return;
    }
    void clip.writeText(text).then(
      () => setRowNotice(said),
      () => setRowNotice('This browser would not give the page clipboard access.'),
    );
  }, []);

  const openInNewTab = useCallback((docId: string) => {
    if (typeof window === 'undefined') return;
    // `noopener` is not optional on a target=_blank: without it the opened tab
    // gets a handle on this one through window.opener.
    window.open(documentShareUrl(docId), '_blank', 'noopener,noreferrer');
  }, []);

  /**
   * The share section of a menu, or nothing.
   *
   * Omitted rather than disabled when there is nowhere to send anything —
   * `useShareToRoom` says the same in its own docs, and for the same reason: a
   * greyed-out Share reads as "this is broken", not as "you are not in any
   * conversations yet".
   */
  const shareSection = useCallback(
    (docs: DocumentInfo[]): DropdownMenuSection[] => {
      if (!share.canShare) return [];
      return [{
        label: 'Share to',
        items: share.destinations.map((dest: ShareDestination) => ({
          label: dest.label,
          onSelect: () => {
            void share.shareDocuments(
              docs.map((d) => ({ id: d.id, title: d.title })),
              dest,
            );
          },
        })),
      }];
    },
    [share],
  );

  const confirmBulkDelete = useCallback(() => {
    // One call per document: `onDeleteDocument` is the only mutation this page
    // is given, and there is no batch endpoint behind it. Snapshotted first —
    // deleting mutates `documents`, and iterating a list that is shrinking
    // underneath the loop skips rows.
    const ids = selectedDocs.map((d) => d.id);
    for (const id of ids) onDeleteDocument(id);
    setBulkDeleteOpen(false);
    clearSelection();
  }, [selectedDocs, onDeleteDocument, clearSelection]);

  const sortProps = (key: SortKey, testId: string) => ({
    sortable: true,
    sortDirection: sortKey === key ? sortDir : null,
    'aria-sort': (sortKey === key
      ? sortDir === 'asc'
        ? 'ascending'
        : 'descending'
      : 'none') as 'ascending' | 'descending' | 'none',
    'data-testid': testId,
    tabIndex: 0,
    onClick: () => toggleSort(key),
    onKeyDown: (e: React.KeyboardEvent<HTMLTableCellElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleSort(key);
      }
    },
  });

  return (
    <div className="px-4">
      {/* Header — hidden when controlled externally (button in toolbar) */}
      {!hideHeader && (
        <PageHeader
          title="Documents"
          description="Everything in this workspace."
          className="mb-4"
          actions={
            <Button data-testid="new-document-btn" variant="primary" onClick={() => setShowModal(true)}>
              <span className="text-base leading-none">+</span>
              New Document
            </Button>
          }
        />
      )}

      {/* Controls. Search and sort are the verbs you use every visit; the bulk
          conversion is a maintenance job you run once, so it sits at the far
          end of this row rather than beside the create button. It lives here
          and not in the header because the header is hidden when the page is
          embedded in the app shell (`hideHeader`), and a migration you can
          only reach from a hidden header is a migration nobody runs. */}
      {documents.length > 0 && (
        <Inline
          data-testid="document-list-controls"
          justify="between"
          align="center"
          className="mb-3"
        >
          <Inline gap="sm" align="center">
            <div data-testid="document-search">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder="Search documents"
                aria-label="Search documents by title"
                className="w-64"
              />
            </div>
            <SectionLabel data-testid="document-list-count">
              {query.trim()
                ? `${visibleDocs.length} of ${documents.length}`
                : `${documents.length} document${documents.length === 1 ? '' : 's'}`}
            </SectionLabel>
          </Inline>
          <Button
            variant="secondary"
            size="sm"
            data-testid="bulk-migration-open"
            onClick={() => setShowMigration(true)}
          >
            Convert documents to pages…
          </Button>
        </Inline>
      )}

      {/* Where a share's answer lands.
          ABOVE the table, not on the row: the gateway can take ten seconds to
          answer, and by then the row is off-screen, re-sorted, on another page
          or deleted. It stays until dismissed — a failure that fades is a
          failure nobody read. `useDocumentShare` also toasts it, for the case
          where the reader has already looked away from the page entirely. */}
      {share.failure && (
        <Banner
          variant="error"
          data-testid="document-share-error"
          className="mb-3"
          onDismiss={share.clearFailure}
        >
          {share.failure}
        </Banner>
      )}
      {rowNotice && (
        <Banner
          variant="info"
          data-testid="document-row-notice"
          className="mb-3"
          onDismiss={() => setRowNotice(null)}
        >
          {rowNotice}
        </Banner>
      )}

      {/* Bulk bar. Present only with a selection, so it costs nothing on the
          ordinary visit, and it carries the COUNT because that is the only
          thing standing between "delete 3" and "delete 300". */}
      {selectedCount > 0 && (
        <Inline
          data-testid="document-bulk-bar"
          gap="sm"
          align="center"
          className="mb-3 rounded-lg border border-accent-border bg-accent-bg px-3 py-2"
        >
          <SectionLabel data-testid="document-bulk-count">
            {selectedCount} selected
          </SectionLabel>
          <Button data-testid="document-bulk-clear" size="sm" variant="ghost" onClick={clearSelection}>
            Clear
          </Button>
          {share.canShare && (
            <span data-testid="document-bulk-share">
              <DropdownMenu
                trigger={<span className="text-xs">Share to…</span>}
                triggerLabel="Share selected documents to a conversation"
                align="start"
                data-testid="document-bulk-share-menu"
                sections={shareSection(selectedDocs)}
              />
            </span>
          )}
          <Button
            data-testid="document-bulk-copy-links"
            size="sm"
            variant="secondary"
            onClick={() => copyLinks(selectedDocs)}
          >
            Copy links
          </Button>
          <Button
            data-testid="document-bulk-delete"
            size="sm"
            variant="danger"
            onClick={() => setBulkDeleteOpen(true)}
          >
            Delete
          </Button>
        </Inline>
      )}

      {/* The list */}
      {documents.length === 0 ? (
        // The action is the point. This page renders with `hideHeader` inside
        // the app shell, so its own "+ New Document" button is not on screen —
        // a brand-new account used to get a sentence telling it to create a
        // document and nothing to create one with, the create button being a
        // small control in the nav row above.
        <EmptyState
          testId="documents-empty"
          title="No documents yet"
          body="Create your first document to get started. Anyone in the workspace will see it here."
          actionLabel="New document"
          actionTestId="documents-empty-create"
          onAction={() => setShowModal(true)}
        />
      ) : visibleDocs.length === 0 ? (
        <EmptyState
          testId="documents-no-matches"
          title="No documents match that search"
          body="Try a shorter word, or clear the search to see everything."
          actionLabel="Clear search"
          onAction={() => setQuery('')}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table data-testid="document-table">
            <TableHead>
              <TableRow>
                <TableTh className="w-8 py-2">
                  <Checkbox
                    data-testid="document-select-all"
                    aria-label="Select every document on this page"
                    checked={allVisibleSelected}
                    indeterminate={someVisibleSelected}
                    onChange={toggleAllVisible}
                  />
                </TableTh>
                <TableTh className="py-2" {...sortProps('title', 'document-sort-title')}>
                  Name
                </TableTh>
                <TableTh className="py-2" {...sortProps('owner', 'document-sort-owner')}>
                  Owner
                </TableTh>
                <TableTh className="py-2" {...sortProps('updated', 'document-sort-updated')}>
                  Last updated
                </TableTh>
                <TableTh className="py-2 text-right">
                  <VisuallyHidden>Actions</VisuallyHidden>
                </TableTh>
              </TableRow>
            </TableHead>
            <TableBody>
              {pagedDocs.map((doc) => {
                const users = presence[doc.id] ?? [];
                const isHovered = hoveredCard === doc.id;
                const owner = ownerName(doc);

                return (
                  <TableRow
                    key={doc.id}
                    clickable
                    data-testid={`document-card-${doc.id}`}
                    onClick={() => onOpenDocument(doc.id)}
                    onMouseEnter={() => setHoveredCard(doc.id)}
                    onMouseLeave={() => setHoveredCard(null)}
                  >
                    <TableTd className="w-8 py-2">
                      {/* `onClick` stops the propagation the primitive exists
                          to handle: the row's own click opens the document, so
                          without it ticking a box navigates away from the list
                          you were trying to select in. */}
                      <Checkbox
                        data-testid={`document-select-${doc.id}`}
                        aria-label={`Select ${doc.title.trim() || 'Untitled document'}`}
                        checked={selected.has(doc.id)}
                        onChange={() => toggleRowSelected(doc.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </TableTd>

                    <TableTd className="py-2">
                      <Inline gap="sm" align="center" wrap={false} className="min-w-0">
                        <span className="shrink-0 text-base leading-none">{doc.icon}</span>
                        <span
                          data-testid="document-card-title"
                          className="truncate font-medium text-text-primary"
                        >
                          {doc.title}
                        </span>
                        <StatusBadge status={doc.status} />
                        {showTypeChip && doc.type && (
                          <Chip tone="neutral" size="sm" className="shrink-0 whitespace-nowrap">
                            {doc.type}
                          </Chip>
                        )}
                        {doc.activeCallSessionId && (
                          <Chip
                            tone="success"
                            size="sm"
                            dot="pulse"
                            className="shrink-0 whitespace-nowrap"
                          >
                            Live Call
                          </Chip>
                        )}
                      </Inline>
                      {doc.description && (
                        <div className="truncate text-xs text-text-secondary">
                          {doc.description}
                        </div>
                      )}
                    </TableTd>

                    <TableTd className="py-2">
                      {owner ? (
                        <UserChip
                          name={owner}
                          avatarSize={20}
                          avatarColor={identityToColor(doc.createdBy)}
                          data-testid="document-card-owner"
                          className="max-w-full"
                        />
                      ) : (
                        <span data-testid="document-card-owner" className="text-text-tertiary">
                          —
                        </span>
                      )}
                    </TableTd>

                    <TableTd className="py-2">
                      <span
                        data-testid="document-card-updated"
                        title={absoluteTime(doc.updatedAt)}
                        className="whitespace-nowrap text-xs text-text-tertiary"
                      >
                        {relativeTime(doc.updatedAt)}
                      </span>
                    </TableTd>

                    <TableTd className="py-2 text-right">
                      <Inline gap="sm" align="center" justify="end" wrap={false}>
                        {users.length > 0 && (
                          <PresenceAvatars
                            users={users.map(toPresenceUser)}
                            size={24}
                            onUserClick={(uid) => onJumpToUser(doc.id, uid)}
                          />
                        )}
                        {/* The × still appears on hover only, but its slot is
                            always there: a control that materialises into a
                            zero-width gap shoves the presence avatars sideways
                            under the pointer, and a row that moves as you
                            reach for it is a row you misclick. */}
                        <span className="flex w-8 justify-end">
                          {isHovered && (
                            <IconButton
                              aria-label="Delete document"
                              variant="danger"
                              size="sm"
                              onClick={(e) => handleDelete(e, doc.id, doc.title)}
                              title="Delete document"
                            >
                              &#215;
                            </IconButton>
                          )}
                        </span>
                        {/* The ⋯ is ALWAYS rendered, unlike the hover ×: it is
                            the keyboard-reachable route to everything on this
                            row, and an action you can only reach with a mouse
                            is an action half the workspace does not have.
                            The wrapper's stopPropagation covers the trigger and
                            the panel alike — React portals bubble through the
                            component tree, so a click on a menu item would
                            otherwise reach the row and open the document behind
                            the menu the moment you picked anything. */}
                        <span
                          data-testid={`document-row-actions-${doc.id}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <DropdownMenu
                            trigger={<span aria-hidden="true">⋯</span>}
                            triggerLabel={`Actions for ${doc.title.trim() || 'Untitled document'}`}
                            triggerTitle="Row actions"
                            align="end"
                            data-testid="document-row-menu"
                            sections={[
                              {
                                items: [
                                  { label: 'Open', onSelect: () => onOpenDocument(doc.id) },
                                  { label: 'Open in new tab', onSelect: () => openInNewTab(doc.id) },
                                  { label: 'Copy link', onSelect: () => copyLinks([doc]) },
                                ],
                              },
                              ...shareSection([doc]),
                              {
                                items: [{
                                  label: 'Delete…',
                                  danger: true,
                                  onSelect: () => setPendingDelete({ id: doc.id, title: doc.title }),
                                }],
                              },
                            ]}
                          />
                        </span>
                      </Inline>
                    </TableTd>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Pagination controls */}
      {visibleDocs.length > DOCS_PER_PAGE && (
        <div
          data-testid="pagination-controls"
          className="mt-4 flex items-center justify-center gap-3 border-t border-border pt-3"
        >
          <Button
            data-testid="pagination-prev"
            variant="secondary"
            size="sm"
            disabled={safeCurrentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <span
            data-testid="pagination-info"
            className="text-[13px] font-medium text-text-secondary"
          >
            Page {safeCurrentPage} of {totalPages}
          </span>
          <Button
            data-testid="pagination-next"
            variant="secondary"
            size="sm"
            disabled={safeCurrentPage >= totalPages}
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
          </Button>
        </div>
      )}

      {/* Bulk sectioned → page conversion. Client-side by necessity: it needs
          each document's live Y.Doc and a live ProseMirror schema. */}
      <BulkMigrationDialog
        open={showMigration}
        onClose={() => setShowMigration(false)}
        documents={documents}
      />

      {/* New document modal */}
      <NewDocumentModal
        open={showModal}
        onClose={() => setShowModal(false)}
        onCreate={onCreateDocument}
      />

      {/* See DocumentHeader for why none of these three asks is window.confirm. */}
      <ConfirmDialog
        open={pendingDelete !== null}
        tone="destructive"
        title={`Delete “${pendingDelete?.title.trim() || 'Untitled document'}”?`}
        body={
          'The document leaves the workspace for everyone, not just you — its sections, comments ' +
          'and version history go with it, and anyone who has it open loses it. There is no undo.'
        }
        confirmLabel="Delete"
        cancelLabel="Keep document"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {/* The bulk ask names the COUNT, and the count is the whole safeguard:
          the difference between meaning to delete three documents and having
          armed three hundred is a number, and this is the last place it is
          shown. */}
      <ConfirmDialog
        open={bulkDeleteOpen}
        tone="destructive"
        title={`Delete ${selectedCount} document${selectedCount === 1 ? '' : 's'}?`}
        body={
          'They leave the workspace for everyone, not just you — sections, comments and version ' +
          'history go with them, and anyone who has one open loses it. There is no undo.'
        }
        confirmLabel={`Delete ${selectedCount}`}
        cancelLabel="Keep documents"
        onConfirm={confirmBulkDelete}
        onCancel={() => setBulkDeleteOpen(false)}
      />
    </div>
  );
}
