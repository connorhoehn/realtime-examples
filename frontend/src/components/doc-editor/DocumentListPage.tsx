// frontend/src/components/doc-editor/DocumentListPage.tsx
//
// Card-based list view of all documents in the workspace.
// Shows document metadata, presence avatars, and actions.

import { useState, useCallback, useMemo } from 'react';
import {
  Button,
  Chip,
  ConfirmDialog,
  EmptyState,
  IconButton,
  PresenceAvatars,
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
 * showing for users without an explicit mode set \u2014 preserves the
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
  // The card the × was clicked on, held until the user answers. Carrying the
  // title along rather than re-deriving it from `documents` keeps the dialog
  // showing the document the user actually aimed at even if the list re-sorts
  // or re-pages underneath the open dialog.
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);

  const DOCS_PER_PAGE = 10;
  const totalPages = Math.max(1, Math.ceil(documents.length / DOCS_PER_PAGE));

  // Reset to page 1 when the documents list changes length (e.g. after delete)
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const paginatedDocs = useMemo(() => {
    const start = (safeCurrentPage - 1) * DOCS_PER_PAGE;
    return documents.slice(start, start + DOCS_PER_PAGE);
  }, [documents, safeCurrentPage]);

  // The × sits on a card whose own click opens the document, so the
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

  return (
    <div className="px-4">
      {/* Header — hidden when controlled externally (button in toolbar) */}
      {!hideHeader && (
      <div className="mb-5 flex items-center justify-between">
        <h1 className="m-0 text-[22px] font-bold text-text-primary">Documents</h1>
        <Button data-testid="new-document-btn" variant="primary" onClick={() => setShowModal(true)}>
          <span className="text-[16px] leading-none">+</span>
          New Document
        </Button>
      </div>
      )}

      {/* Bulk conversion entry point.
          Rendered outside the header row because the header is hidden when the
          page is embedded in the app shell (`hideHeader`), and a migration you
          can only reach from a hidden header is a migration nobody runs. */}
      {documents.length > 0 && (
        <div className="mb-3 flex items-center justify-end">
          <Button
            variant="secondary"
            size="sm"
            data-testid="bulk-migration-open"
            onClick={() => setShowMigration(true)}
          >
            Convert documents to pages…
          </Button>
        </div>
      )}

      {/* Document cards */}
      {documents.length === 0 ? (
        <EmptyState
          testId="documents-empty"
          title="No documents yet"
          body="Create your first document to get started."
        />
      ) : (
        <div className="flex flex-col gap-3">
          {paginatedDocs.map((doc) => {
            const users = presence[doc.id] ?? [];
            const isHovered = hoveredCard === doc.id;

            return (
              <div
                key={doc.id}
                data-testid={`document-card-${doc.id}`}
                onClick={() => onOpenDocument(doc.id)}
                onMouseEnter={() => setHoveredCard(doc.id)}
                onMouseLeave={() => setHoveredCard(null)}
                className={[
                  'relative flex cursor-pointer items-center gap-4 rounded-lg border border-border',
                  'bg-surface px-4 py-3.5 text-text-primary transition-shadow',
                  isHovered ? 'shadow-[0_4px_12px_rgba(0,0,0,0.08)]' : 'shadow-none',
                ].join(' ')}
              >
                {/* Icon */}
                <span className="shrink-0 text-[24px]">{doc.icon}</span>

                {/* Left: metadata */}
                <div className="min-w-0 flex-1">
                  <div className="mb-0.5 flex items-center gap-2">
                    <span
                      data-testid="document-card-title"
                      className="truncate text-[15px] font-semibold text-text-primary"
                    >
                      {doc.title}
                    </span>
                    <StatusBadge status={doc.status} />
                    {doc.type && (
                      <Chip tone="neutral" size="sm" className="shrink-0 whitespace-nowrap">
                        {doc.type}
                      </Chip>
                    )}
                    {doc.activeCallSessionId && (
                      <Chip tone="success" size="sm" dot="pulse" className="shrink-0 whitespace-nowrap">
                        Live Call
                      </Chip>
                    )}
                  </div>
                  {doc.description && (
                    <div className="mb-0.5 truncate text-[13px] text-text-secondary">
                      {doc.description}
                    </div>
                  )}
                  <div className="text-[12px] text-text-tertiary">
                    Updated {relativeTime(doc.updatedAt)}
                  </div>
                </div>

                {/* Right: presence */}
                {users.length > 0 && (
                  <div className="shrink-0">
                    <PresenceAvatars
                      users={users.map(toPresenceUser)}
                      size={32}
                      onUserClick={(uid) => onJumpToUser(doc.id, uid)}
                    />
                  </div>
                )}

                {/* Delete button (hover-only) */}
                {isHovered && (
                  <IconButton
                    aria-label="Delete document"
                    variant="danger"
                    size="sm"
                    onClick={(e) => handleDelete(e, doc.id, doc.title)}
                    title="Delete document"
                    className="absolute right-2 top-2"
                  >
                    &#215;
                  </IconButton>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination controls */}
      {documents.length > DOCS_PER_PAGE && (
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
