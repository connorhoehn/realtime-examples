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

import { useState, useCallback, useMemo, useEffect } from 'react';
import {
  Button,
  Chip,
  ConfirmDialog,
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
  type PresenceAvatarUser,
  type PresenceMode,
} from '@connorhoehn/ui-components/shared';
import { NewDocumentModal, type DocumentShape } from '@connorhoehn/ui-components/doc-editor';
import { identityToColor } from '../../utils/identity';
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

  const DOCS_PER_PAGE = 25;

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

      {/* The list */}
      {documents.length === 0 ? (
        <EmptyState
          testId="documents-empty"
          title="No documents yet"
          body="Create your first document to get started."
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
    </div>
  );
}
