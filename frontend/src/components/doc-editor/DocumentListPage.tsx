// frontend/src/components/doc-editor/DocumentListPage.tsx
//
// Card-based list view of all documents in the workspace.
// Shows document metadata, presence avatars, and actions.

import { useState, useCallback, useMemo } from 'react';
import {
  ConfirmDialog,
  PresenceAvatars,
  type PresenceAvatarUser,
  type PresenceMode,
} from '@connorhoehn/ui-components/shared';
import { NewDocumentModal } from '@connorhoehn/ui-components/doc-editor';
import { colors } from '../../constants/styles';
import { identityToColor } from '../../utils/identity';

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
  onCreateDocument: (meta: { title: string; type: string; description?: string }) => void;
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
// dark card instead of glowing as a pastel chip. Light-mode hues shift by one
// step within the same family (amber-100 -> amber-50 and so on), which is the
// intended cost of making them theme-aware.
const STATUS_STYLES: Record<string, { bg: string; color: string }> = {
  draft:    { bg: 'var(--color-warning-bg, #fef3c7)', color: 'var(--color-warning-fg, #92400e)' },
  review:   { bg: 'var(--color-info-bg, #dbeafe)',    color: 'var(--color-info-fg, #1e40af)' },
  final:    { bg: 'var(--color-success-bg, #d1fae5)', color: 'var(--color-success-fg, #065f46)' },
  archived: { bg: 'var(--color-neutral-bg, #f1f5f9)', color: 'var(--color-neutral-fg, #475569)' },
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.draft;
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        fontSize: 11,
        fontWeight: 600,
        borderRadius: 9999,
        background: style.bg,
        color: style.color,
        textTransform: 'capitalize',
        lineHeight: '18px',
      }}
    >
      {status}
    </span>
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
    <div style={{ padding: '0 16px' }}>
      {/* Header — hidden when controlled externally (button in toolbar) */}
      {!hideHeader && (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 20,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--color-text-primary, #1e293b)' }}>Documents</h1>
        <button
          data-testid="new-document-btn"
          onClick={() => setShowModal(true)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 16px',
            fontSize: 14,
            fontWeight: 600,
            border: 'none',
            borderRadius: 8,
            background: '#3b82f6',
            color: '#ffffff',
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          <span style={{ fontSize: 16, lineHeight: 1 }}>+</span>
          New Document
        </button>
      </div>
      )}

      {/* Document cards */}
      {documents.length === 0 ? (
        <div
          data-testid="documents-empty"
          style={{
            textAlign: 'center',
            padding: '48px 16px',
            color: 'var(--color-text-tertiary, #94a3b8)',
            fontSize: 15,
          }}
        >
          No documents yet. Create your first document to get started.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 16,
                  padding: '14px 16px',
                  background: 'var(--color-surface, #ffffff)',
                  border: '1px solid var(--color-border, #e2e8f0)',
                  borderRadius: 8,
                  cursor: 'pointer',
                  position: 'relative',
                  transition: 'box-shadow 0.15s',
                  boxShadow: isHovered ? '0 4px 12px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                {/* Icon */}
                <span style={{ fontSize: 24, flexShrink: 0 }}>{doc.icon}</span>

                {/* Left: metadata */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                    <span
                      data-testid="document-card-title"
                      style={{
                        fontSize: 15,
                        fontWeight: 600,
                        color: 'var(--color-text-primary, #1e293b)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {doc.title}
                    </span>
                    <StatusBadge status={doc.status} />
                    {doc.type && (
                      <span style={{
                        display: 'inline-block',
                        padding: '1px 8px',
                        fontSize: 11,
                        fontWeight: 600,
                        borderRadius: 9999,
                        background: 'var(--color-surface-hover, #f1f5f9)',
                        color: 'var(--color-text-secondary, #475569)',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}>
                        {doc.type}
                      </span>
                    )}
                    {doc.activeCallSessionId && (
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 8px',
                        fontSize: 11,
                        fontWeight: 600,
                        borderRadius: 9999,
                        background: 'var(--color-success-bg, #dcfce7)',
                        color: 'var(--color-success-fg, #166534)',
                        lineHeight: '18px',
                      }}>
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--color-success, #16a34a)', animation: 'pulse 1.5s infinite' }} />
                        Live Call
                      </span>
                    )}
                  </div>
                  {doc.description && (
                    <div
                      style={{
                        fontSize: 13,
                        color: 'var(--color-text-secondary, #64748b)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginBottom: 2,
                      }}
                    >
                      {doc.description}
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: 'var(--color-text-tertiary, #94a3b8)' }}>
                    Updated {relativeTime(doc.updatedAt)}
                  </div>
                </div>

                {/* Right: presence */}
                {users.length > 0 && (
                  <div style={{ flexShrink: 0 }}>
                    <PresenceAvatars
                      users={users.map(toPresenceUser)}
                      size={32}
                      onUserClick={(uid) => onJumpToUser(doc.id, uid)}
                    />
                  </div>
                )}

                {/* Delete button (hover-only) */}
                {isHovered && (
                  <button
                    onClick={(e) => handleDelete(e, doc.id, doc.title)}
                    title="Delete document"
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 8,
                      width: 22,
                      height: 22,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: 'none',
                      borderRadius: 4,
                      background: 'var(--color-danger-bg, #fee2e2)',
                      color: 'var(--color-danger-fg, #dc2626)',
                      fontSize: 14,
                      lineHeight: 1,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      padding: 0,
                    }}
                  >
                    &#215;
                  </button>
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
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            marginTop: 16,
            paddingTop: 12,
            borderTop: `1px solid ${colors.border}`,
          }}
        >
          <button
            data-testid="pagination-prev"
            disabled={safeCurrentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            style={{
              padding: '6px 14px',
              fontSize: 13,
              fontWeight: 600,
              fontFamily: 'inherit',
              border: `1px solid ${colors.border}`,
              borderRadius: 6,
              background: safeCurrentPage <= 1 ? colors.surfaceInset : colors.surface,
              color: safeCurrentPage <= 1 ? colors.textDisabled : colors.textSecondary,
              cursor: safeCurrentPage <= 1 ? 'not-allowed' : 'pointer',
            }}
          >
            Previous
          </button>
          <span
            data-testid="pagination-info"
            style={{ fontSize: 13, color: colors.textSecondary, fontWeight: 500 }}
          >
            Page {safeCurrentPage} of {totalPages}
          </span>
          <button
            data-testid="pagination-next"
            disabled={safeCurrentPage >= totalPages}
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            style={{
              padding: '6px 14px',
              fontSize: 13,
              fontWeight: 600,
              fontFamily: 'inherit',
              border: `1px solid ${colors.border}`,
              borderRadius: 6,
              background: safeCurrentPage >= totalPages ? colors.surfaceInset : colors.surface,
              color: safeCurrentPage >= totalPages ? colors.textDisabled : colors.textSecondary,
              cursor: safeCurrentPage >= totalPages ? 'not-allowed' : 'pointer',
            }}
          >
            Next
          </button>
        </div>
      )}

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
