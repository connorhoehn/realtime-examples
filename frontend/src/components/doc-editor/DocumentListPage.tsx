// frontend/src/components/doc-editor/DocumentListPage.tsx
//
// "All documents" — the workspace's document search (documents-detail PLAN,
// lane L2; mockup `exec-ac864c57`).
//
// It used to be a table of every document the gateway lists, filtered by title
// in the browser. That shape could not rank by what a document says, and it
// drew titles the viewer's `document:read` (#135) refuses. Now:
//
// - The results come from platform-api `GET /api/document-search` through
//   realtime-modules `useDocumentSearch`: ranked (title > summary > body,
//   recency breaks ties), paged, read-scoped, debounced and cancelled per
//   keystroke. Kind / owner / folder / date filters and the sort go to the
//   server too (NFR #230).
// - Rows are `DocumentResultList`: kind mark, title, the opening sentence,
//   folder · age. The Add / Added toggle puts a document into the prompt
//   context (`usePromptContext`, lane L3's store) and a row drags the same
//   payload onto the composer.
// - Owner, versions, history, share, rename, move and delete live in the row's
//   ⋯ menu — no table columns.
// - The hint line and the composer under the list are the route's
//   (`AllDocumentsComposer` — ContextComposer + `useAllDocumentsComposer`, lane L3).
//
// ## Where a failed share appears
//
// NOT on the row: the gateway's answer can arrive ten seconds later, by which
// time the row can be off-screen or gone. It lands in a toast and in a
// dismissible banner above the list that names the document and the
// destination. See `useDocumentShare`.

import { useState, useCallback, useMemo, useEffect, type ReactNode } from 'react';
import {
  Banner,
  Button,
  Chip,
  ConfirmDialog,
  DocumentResultList,
  DropdownMenu,
  EmptyState,
  FilePickerButton,
  FilterChip,
  FilterPopover,
  Inline,
  Input,
  PageHeader,
  SearchInput,
  SectionLabel,
  Stack,
  Text,
  type DocumentResultItem,
  type DropdownMenuSection,
} from '@connorhoehn/ui-components/shared';
import { CallPresenceIndicator } from '@connorhoehn/ui-components/shared';
import { ChevronIcon, PlusIcon, SlidersIcon, UploadIcon } from '@connorhoehn/ui-components/shared';
import { usePromptContext } from '@connorhoehn/ui-components/hooks';
import { useDocumentCallIndicators } from './call/useDocumentCallIndicators';
import { NewDocumentModal, type DocumentShape, type NewDocumentModalProps } from '@connorhoehn/ui-components/doc-editor';
import {
  useDocumentSearch,
  type DocumentSearchFilters,
  type DocumentSearchItem,
  type DocumentSearchKind,
  type DocumentSearchSort,
} from '@connorhoehn/realtime-modules/client';
import {
  useDocumentShare,
  documentShareUrl,
  type ShareDestination,
} from '../../hooks/useDocumentShare';
import { useOptionalIdentity } from '../../contexts/IdentityContext';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { PLATFORM_API_URL } from '../../utils/platformApi';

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
  /**
   * The document this one sits under in the explorer, or null for a root.
   * Absent on a record the store wrote before the tree existed — treated as a
   * root. See `DocumentExplorer`.
   */
  parentId?: string | null;
  /** Order among siblings. Lower first; ties fall back to `updatedAt`. */
  position?: number;
}

export interface PresenceInfo {
  avatarUrl?: string;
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
  /**
   * "New document → Presentation". Given this, the modal hands over the deck's
   * starting point instead of calling `onCreateDocument`, and the caller
   * drafts it, creates the row and files its v1 before opening the editor.
   */
  onCreateFromFixture?: NewDocumentModalProps['onCreateFromFixture'];
  /** The Documents search behind "From a project document". */
  onSearchDocumentSources?: NewDocumentModalProps['onSearchDocuments'];
  /** The transcripts behind "From a transcript". */
  deckRecordings?: NewDocumentModalProps['recordings'];
  /** `v2 · 7 slides` per presentation row, keyed by document id. */
  deckSummaries?: Readonly<Record<string, { revisionLabel: string; slideCount: number }>>;
  /** Open the editor with its revision history panel visible. */
  onOpenHistory?: (documentId: string) => void;
  /** Hide the header row (title + new button) when controlled externally */
  hideHeader?: boolean;
  /** Rename a document. Return false for one the viewer may not rename (no item is drawn). */
  onRenameDocument?: (documentId: string, title: string) => void;
  canRenameDocument?: (doc: DocumentInfo) => boolean;
  /** Re-file a document under another type folder (the explorer's "Move to"). */
  onMoveDocument?: (documentId: string, type: string) => void;
  /** Open the document with the workbench on its Details tab. */
  onViewDetails?: (documentId: string) => void;
  /**
   * "Upload": the files the reader picked (`.md`, `.txt`). The route makes a
   * page from each; absent = no Upload button.
   */
  onUploadFiles?: (files: File[]) => void;
  /** Bumped by the route when the document list changes, so search re-reads. */
  searchRefreshKey?: unknown;
  /** Below the hint line: the prompt composer (lane L3's slot). */
  footer?: ReactNode;
}

// ---------------------------------------------------------------------------
// Search controls
// ---------------------------------------------------------------------------

const SORT_LABELS: Record<DocumentSearchSort, string> = {
  relevance: 'Relevance',
  updated: 'Last changed',
  name: 'Name',
};

const KIND_LABELS: Record<DocumentSearchKind, string> = {
  page: 'Pages',
  presentation: 'Presentations',
  diagram: 'Diagrams',
};

type DateFilter = 'any' | 'day' | 'week' | 'month';
const DATE_LABELS: Record<DateFilter, string> = { any: 'Any time', day: 'Past day', week: 'Past week', month: 'Past month' };
const DATE_MS: Record<Exclude<DateFilter, 'any'>, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };

/**
 * A page of search rows plus the gateway list: the list is live (a create or a
 * delete lands at once), the search row carries the summary and folder. A row
 * the list no longer has was deleted; it drops out before the next search.
 */
function resultItem(item: DocumentSearchItem, attached: boolean): DocumentResultItem {
  return {
    id: item.id,
    title: item.title,
    summary: item.summary,
    kind: item.kind,
    folder: item.folderName,
    updatedAt: item.updatedAt,
    attached,
  };
}

export default function DocumentListPage({
  documents,
  onOpenDocument,
  onCreateDocument,
  onCreateFromFixture,
  onSearchDocumentSources,
  deckRecordings,
  deckSummaries,
  onDeleteDocument,
  onOpenHistory,
  hideHeader,
  onRenameDocument,
  canRenameDocument,
  onMoveDocument,
  onViewDetails,
  onUploadFiles,
  searchRefreshKey,
  footer,
}: DocumentListPageProps) {
  const identity = useOptionalIdentity();
  const [query, setQuery] = useState('');
  const [sortChoice, setSortChoice] = useState<DocumentSearchSort | null>(null);
  const [kinds, setKinds] = useState<DocumentSearchKind[]>([]);
  const [owners, setOwners] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [date, setDate] = useState<DateFilter>('any');
  const [currentId, setCurrentId] = useState<string | null>(null);

  // "Relevance" only means something with words; without them the list is
  // newest first, and a remembered Relevance choice waits for the next query.
  const hasWords = query.trim().length > 0;
  const sort: DocumentSearchSort = sortChoice && (sortChoice !== 'relevance' || hasWords) ? sortChoice : hasWords ? 'relevance' : 'updated';
  const [sinceAt, setSinceAt] = useState<number | null>(null);
  useEffect(() => { setSinceAt(date === 'any' ? null : Date.now() - DATE_MS[date]); }, [date]);
  const filters = useMemo<DocumentSearchFilters>(() => ({
    ...(kinds.length ? { kind: kinds } : {}),
    ...(owners.length ? { owner: owners } : {}),
    ...(folder ? { folder } : {}),
    ...(sinceAt !== null ? { since: sinceAt } : {}),
  }), [kinds, owners, folder, sinceAt]);
  const activeFilters = (kinds.length ? 1 : 0) + (owners.length ? 1 : 0) + (folder ? 1 : 0) + (date !== 'any' ? 1 : 0);

  const search = useDocumentSearch({
    apiBaseUrl: PLATFORM_API_URL,
    idToken: identity?.idToken ?? null,
    query,
    sort,
    filters,
    refreshKey: searchRefreshKey,
  });

  const docById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const prompt = usePromptContext();
  // A row the live list no longer has was deleted since the search answered.
  // …and one in the trash (a soft delete) is not listed until it is restored.
  const trashed = useDocumentsDomainOptional()?.trashedDocuments;
  const trashedIds = useMemo(() => new Set((trashed ?? []).map((d) => d.id)), [trashed]);
  const rows = useMemo(
    () => search.items
      .filter((item) => documents.length === 0 || docById.has(item.id))
      .filter((item) => !trashedIds.has(item.id))
      .map((item) => resultItem(item, prompt.has(item.id))),
    [search.items, documents.length, docById, prompt, trashedIds],
  );

  // A live call on a row (SPEC §2.7): "Call · N" with the face pile, opening
  // the document (whose head then offers Join · N).
  const rowIds = useMemo(() => rows.map((r) => r.id), [rows]);
  const callIndicators = useDocumentCallIndicators(rowIds, identity?.idToken ?? null);
  const rowTrailing = useCallback((item: DocumentResultItem) => {
    const call = callIndicators.get(item.id);
    if (!call) return null;
    return (
      <CallPresenceIndicator
        participants={[]}
        count={call.participantCount}
        label={call.title}
        onClick={() => onOpenDocument(item.id)}
      />
    );
  }, [callIndicators, onOpenDocument]);

  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const commitRename = () => {
    const next = renameDraft.trim();
    if (renaming && onRenameDocument && next && next !== renaming.title) onRenameDocument(renaming.id, next);
    setRenaming(null);
  };
  // The folders a document can be moved to — the same type folders the rail draws.
  const folderTypes = useMemo(
    () => [...new Set(documents.map((d) => d.type?.trim() ?? ''))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))),
    [documents],
  );
  const [newShape, setNewShape] = useState<DocumentShape | null>(null);
  // The row the ⋯ Delete was picked on, held until the user answers, with its
  // title — the list can re-sort under the open dialog.
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  /** Non-share row feedback (copy link) — shares get their own banner. */
  const [rowNotice, setRowNotice] = useState<string | null>(null);

  const share = useDocumentShare();

  useEffect(() => {
    if (!rowNotice) return;
    const t = setTimeout(() => setRowNotice(null), 4000);
    return () => clearTimeout(t);
  }, [rowNotice]);

  const copyLinks = useCallback((docs: Array<{ id: string }>) => {
    const text = docs.map((d) => documentShareUrl(d.id)).join('\n');
    const said = docs.length === 1 ? 'Link copied' : `${docs.length} links copied`;
    // `navigator.clipboard` is absent over plain http and in jsdom, and a
    // rejected write is the browser refusing permission — both silent otherwise.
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
    // `noopener` keeps the opened tab from getting a handle on this one.
    window.open(documentShareUrl(docId), '_blank', 'noopener,noreferrer');
  }, []);

  /** The share section of a menu — omitted, not greyed, when there is nowhere to send anything. */
  const shareSection = useCallback(
    (docs: Array<{ id: string; title: string }>): DropdownMenuSection[] => {
      if (!share.canShare) return [];
      return [{
        label: 'Share to',
        items: share.destinations.map((dest: ShareDestination) => ({
          label: dest.label,
          onSelect: () => { void share.shareDocuments(docs, dest); },
        })),
      }];
    },
    [share],
  );

  const rowMenu = useCallback((row: DocumentResultItem): DropdownMenuSection[] => {
    const doc = docById.get(row.id);
    const hit = search.items.find((i) => i.id === row.id);
    const owner = hit?.ownerName || doc?.createdByName || hit?.ownerId || doc?.createdBy;
    const deck = deckSummaries?.[row.id];
    return [
      ...(owner || deck ? [{
        label: [owner ? `Owned by ${owner}` : null, deck ? `${deck.revisionLabel} · ${deck.slideCount} slides` : null].filter(Boolean).join(' · '),
        items: [],
      }] : []),
      {
        items: [
          { label: 'Open', onSelect: () => onOpenDocument(row.id) },
          { label: 'Open in new tab', onSelect: () => openInNewTab(row.id) },
          { label: 'Copy link', onSelect: () => copyLinks([row]) },
          ...(onOpenHistory ? [{ label: 'Versions', onSelect: () => onOpenHistory(row.id) }] : []),
          ...(onRenameDocument && doc && (canRenameDocument?.(doc) ?? true)
            ? [{ label: 'Rename…', onSelect: () => { setRenaming({ id: row.id, title: row.title }); setRenameDraft(row.title); } }]
            : []),
          ...(onMoveDocument && doc
            ? [{
              label: 'Move to',
              submenu: [{
                items: folderTypes.filter((t) => t !== (doc.type ?? '')).map((t) => ({ label: t || 'Other', onSelect: () => onMoveDocument(row.id, t) })),
              }],
            }]
            : []),
          ...(onViewDetails ? [{ label: 'View details', onSelect: () => onViewDetails(row.id) }] : []),
        ],
      },
      ...shareSection([{ id: row.id, title: row.title || 'Untitled document' }]),
      { items: [{ label: 'Delete…', danger: true, onSelect: () => setPendingDelete({ id: row.id, title: row.title }) }] },
    ];
  }, [docById, search.items, deckSummaries, onOpenDocument, openInNewTab, copyLinks, onOpenHistory, onRenameDocument, canRenameDocument, onMoveDocument, folderTypes, onViewDetails, shareSection]);

  const confirmDelete = useCallback(() => {
    if (pendingDelete) onDeleteDocument(pendingDelete.id);
    setPendingDelete(null);
  }, [pendingDelete, onDeleteDocument]);

  const toggleIn = <T,>(list: T[], value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const clearFilters = () => { setKinds([]); setOwners([]); setFolder(null); setDate('any'); };

  const newMenu: DropdownMenuSection[] = [{
    items: [
      { label: 'Page', description: 'A document to write in', onSelect: () => setNewShape('page') },
      { label: 'Presentation', description: 'Slides from your material', onSelect: () => setNewShape('presentation') },
      { label: 'Diagram', description: 'A whiteboard', onSelect: () => setNewShape('diagram') },
    ],
  }, {
    items: [{ label: 'From a template…', onSelect: () => setNewShape('page') }],
  }];

  const libraryTotal = search.libraryTotal || documents.length;
  const workspaceEmpty = !search.loading && libraryTotal === 0 && !hasWords && activeFilters === 0;
  const resultLabel = `${search.total} result${search.total === 1 ? '' : 's'}`;
  const showSkeletonCount = search.loading && search.items.length === 0;

  return (
    <Stack gap="none" className="h-full min-h-0 min-w-0" data-testid="document-list-page">
      <Stack gap="md" className="px-6 pb-2 pt-3">
        {!hideHeader && (
          <PageHeader
            title="All documents"
            badge={<Chip size="md" data-testid="document-list-total">{libraryTotal}</Chip>}
            actions={
              <>
                {onUploadFiles && (
                  <FilePickerButton
                    accept=".md,.markdown,.txt,text/markdown,text/plain"
                    multiple
                    icon={<UploadIcon size={18} />}
                    onFiles={onUploadFiles}
                    data-testid="document-upload"
                  >
                    Upload
                  </FilePickerButton>
                )}
                <DropdownMenu
                  triggerVariant="primary"
                  trigger={<><PlusIcon size={18} /><span>New</span><ChevronIcon size={14} dir="down" /></>}
                  triggerLabel="New document"
                  triggerTestId="new-document-btn"
                  align="end"
                  sections={newMenu}
                  data-testid="new-document-menu"
                />
              </>
            }
          />
        )}
        {!workspaceEmpty && (
          <Inline gap="sm" align="center" data-testid="document-list-controls">
            <SearchInput
              size="md"
              value={query}
              onChange={setQuery}
              placeholder="Search documents"
              aria-label="Search documents"
              className="min-w-0 flex-1"
              data-testid="document-search-input"
            />
            <FilterPopover
              trigger="icon"
              size="md"
              icon={<SlidersIcon />}
              label="Filter documents"
              activeCount={activeFilters}
              onClear={clearFilters}
              placement="bottom-end"
              data-testid="document-filters"
            >
              <Stack gap="md">
                <Stack gap="xs">
                  <SectionLabel>Kind</SectionLabel>
                  <Inline gap="xs" wrap>
                    {(Object.keys(KIND_LABELS) as DocumentSearchKind[]).map((k) => (
                      <FilterChip key={k} active={kinds.includes(k)} onClick={() => setKinds((v) => toggleIn(v, k))}>
                        {KIND_LABELS[k]}
                      </FilterChip>
                    ))}
                  </Inline>
                </Stack>
                {search.facets.owners.length > 0 && (
                  <Stack gap="xs">
                    <SectionLabel>Owner</SectionLabel>
                    <Inline gap="xs" wrap>
                      {search.facets.owners.slice(0, 8).map((o) => (
                        <FilterChip key={o.id} active={owners.includes(o.id)} onClick={() => setOwners((v) => toggleIn(v, o.id))}>
                          {o.id === identity?.userId ? 'Me' : o.name}
                        </FilterChip>
                      ))}
                    </Inline>
                  </Stack>
                )}
                {search.facets.folders.length > 0 && (
                  <Stack gap="xs">
                    <SectionLabel>Folder</SectionLabel>
                    <Inline gap="xs" wrap>
                      {search.facets.folders.filter((f) => !f.parentFolderId).map((f) => (
                        <FilterChip key={f.id} active={folder === f.id} onClick={() => setFolder((v) => (v === f.id ? null : f.id))}>
                          {f.name}
                        </FilterChip>
                      ))}
                      <FilterChip active={folder === 'unfiled'} onClick={() => setFolder((v) => (v === 'unfiled' ? null : 'unfiled'))}>Unfiled</FilterChip>
                    </Inline>
                  </Stack>
                )}
                <Stack gap="xs">
                  <SectionLabel>Changed</SectionLabel>
                  <Inline gap="xs" wrap>
                    {(Object.keys(DATE_LABELS) as DateFilter[]).map((d) => (
                      <FilterChip key={d} active={date === d} onClick={() => setDate(d)}>{DATE_LABELS[d]}</FilterChip>
                    ))}
                  </Inline>
                </Stack>
              </Stack>
            </FilterPopover>
          </Inline>
        )}
        {!workspaceEmpty && (
          <Inline gap="xs" align="center" className="text-sm text-text-secondary" data-testid="document-list-count">
            <Text aria-live="polite" data-testid="document-result-count">{showSkeletonCount ? 'Searching…' : resultLabel}</Text>
            <Text aria-hidden="true">·</Text>
            <DropdownMenu
              triggerVariant="link"
              trigger={<><span>{SORT_LABELS[sort]}</span><ChevronIcon size={14} dir="down" /></>}
              triggerLabel={`Sort by ${SORT_LABELS[sort]}`}
              triggerTestId="document-sort"
              sections={[{
                items: (['relevance', 'updated', 'name'] as DocumentSearchSort[])
                  .filter((k) => k !== 'relevance' || hasWords)
                  .map((k) => ({ label: SORT_LABELS[k], checked: sort === k, onSelect: () => setSortChoice(k) })),
              }]}
              data-testid="document-sort-menu"
            />
          </Inline>
        )}
      </Stack>

      <Stack gap="none" className="min-h-0 flex-1 overflow-auto px-6 pb-3">
        {/* Where a share's answer lands: above the list, not on the row, and
            it stays until dismissed. `useDocumentShare` also toasts it. */}
        {share.failure && (
          <Banner variant="error" data-testid="document-share-error" className="mb-3" onDismiss={share.clearFailure}>
            {share.failure}
          </Banner>
        )}
        {rowNotice && (
          <Banner variant="info" data-testid="document-row-notice" className="mb-3" onDismiss={() => setRowNotice(null)}>
            {rowNotice}
          </Banner>
        )}
        {search.error && (
          <Banner variant="error" data-testid="document-search-error" className="mb-3" onDismiss={search.refresh}>
            {search.error}
          </Banner>
        )}

        {workspaceEmpty ? (
          <EmptyState
            title="No documents yet"
            description="Create a page, a presentation or a diagram to get started."
            action={<Button variant="primary" onClick={() => setNewShape('page')} data-testid="empty-new-document">New document</Button>}
          />
        ) : (
          <DocumentResultList
            items={rows}
            currentId={currentId ?? rows[0]?.id ?? null}
            onCurrentChange={setCurrentId}
            onOpen={(item) => onOpenDocument(item.id)}
            onToggleAttach={(item) => { prompt.toggle({ id: item.id, title: item.title, kind: item.kind }); }}
            rowMenu={rowMenu}
            rowTrailing={rowTrailing}
            aria-label="Search results"
            emptyState={search.loading ? null : (
              <EmptyState
                title={hasWords ? `Nothing matches “${query.trim()}”` : 'No documents match these filters'}
                description="Try other words, or clear the filters."
                action={<Button variant="secondary" onClick={() => { setQuery(''); clearFilters(); }} data-testid="document-search-reset">Clear search</Button>}
              />
            )}
          />
        )}
        {search.hasMore && (
          <Inline justify="center" className="py-3">
            <Button variant="secondary" size="sm" disabled={search.loadingMore} onClick={search.loadMore} data-testid="document-load-more">
              {search.loadingMore ? 'Loading…' : 'Show more'}
            </Button>
          </Inline>
        )}
      </Stack>

      {footer}

      <NewDocumentModal
        open={newShape !== null}
        initialShape={newShape ?? 'page'}
        onClose={() => setNewShape(null)}
        onCreate={(meta) => { setNewShape(null); onCreateDocument(meta); }}
        {...(onCreateFromFixture ? {
          onCreateFromFixture: (request: Parameters<NonNullable<NewDocumentModalProps['onCreateFromFixture']>>[0]) => {
            setNewShape(null);
            onCreateFromFixture(request);
          },
        } : {})}
        {...(onSearchDocumentSources ? { onSearchDocuments: onSearchDocumentSources } : {})}
        {...(deckRecordings ? { recordings: deckRecordings } : {})}
      />

      <ConfirmDialog
        open={renaming !== null}
        title="Rename"
        confirmLabel="Rename"
        confirmDisabled={!renameDraft.trim() || renameDraft.trim() === renaming?.title}
        onConfirm={commitRename}
        onCancel={() => setRenaming(null)}
      >
        <Input
          autoFocus
          aria-label="New name"
          value={renameDraft}
          onChange={(event) => setRenameDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commitRename(); } }}
          data-testid="document-rename-input"
        />
      </ConfirmDialog>

      {/* See DocumentHeader for why this ask is not window.confirm. */}
      <ConfirmDialog
        open={pendingDelete !== null}
        tone="destructive"
        title={`Delete “${pendingDelete?.title.trim() || 'Untitled document'}”?`}
        body={
          'The document leaves the workspace for everyone, not just you — its comments ' +
          'and version history go with it, and anyone who has it open loses it. There is no undo.'
        }
        confirmLabel="Delete"
        cancelLabel="Keep document"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </Stack>
  );
}

