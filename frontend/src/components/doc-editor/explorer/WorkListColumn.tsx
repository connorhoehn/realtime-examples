// frontend/src/components/doc-editor/explorer/WorkListColumn.tsx
//
// The explorer rail grouped by Status (PLAN §1.4): library `WorkListView`
// over realtime-modules `useWorkList`, for the scope `workScopeFor` picks.
//
// `useWorkColumn` owns the data and the writes; the explorer calls it once and
// hands the result to both this column and the scope header above the three
// panes (`ScopeHeaderBinding`), so the header's counts and the list are the
// same read. A tick or a drag is a PATCH on the document's work row; the list
// then moves on the platform's `doc:work_updated` signal, the same frame every
// other open tab gets — nothing here re-reads on a timer.

import { useCallback, useMemo, useState } from 'react';
import {
  patchDocumentWork,
  useWorkList,
  type WorkListRow,
  type WorkRollup,
} from '@connorhoehn/realtime-modules/client';
import {
  WorkListView,
  type WorkListFilterFacet,
  type WorkListItem,
} from '@connorhoehn/ui-components/shared';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import type { DocumentInfo } from '../DocumentListPage';
import {
  buildWorkListModel,
  DEFAULT_WORK_SORT,
  documentsInScope,
  EMPTY_WORK_FILTER,
  mergeScopeRows,
  planToggleDone,
  planWorkReorder,
  priorityTier,
  WORK_SORT_OPTIONS,
  workFilterCount,
  workFilterOptions,
  type WorkFilter,
  type PlannedWorkWrite,
  type WorkListModel,
  type WorkScope,
  type WorkSort,
  type WorkTab,
} from './workListModel';

export interface WorkColumnState {
  scope: WorkScope | null;
  model: WorkListModel;
  /** The platform's rows only (no untracked documents). */
  rows: readonly WorkListRow[];
  rollup: WorkRollup | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  sort: WorkSort;
  setSort: (sort: WorkSort) => void;
  tab: WorkTab;
  setTab: (tab: WorkTab) => void;
  filter: WorkFilter;
  setFilter: (filter: WorkFilter) => void;
  /** The filter panel's facets (kind, owner, status) over the scope's rows. */
  facets: WorkListFilterFacet[];
  /** A write the platform refused, until dismissed or the next write. */
  writeError: string | null;
  clearWriteError: () => void;
  toggleDone: (item: WorkListItem, done: boolean) => void;
  reorder: (itemId: string, toGroupId: string, index: number) => void;
}

export interface UseWorkColumnOptions {
  enabled: boolean;
  scope: WorkScope | null;
  documents: readonly DocumentInfo[];
  idToken: string | null;
  people: Readonly<Record<string, { name: string; avatarUrl?: string }>>;
}

export function useWorkColumn({ enabled, scope, documents, idToken, people }: UseWorkColumnOptions): WorkColumnState {
  const list = useWorkList(scope?.scopeId ?? null, {
    apiBaseUrl: PLATFORM_API_URL,
    idToken,
    enabled: enabled && !!scope,
  });
  const [sort, setSort] = useState<WorkSort>(DEFAULT_WORK_SORT);
  const [filter, setFilter] = useState<WorkFilter>(EMPTY_WORK_FILTER);
  const [tab, setTab] = useState<WorkTab>('work');
  const [pendingDone, setPendingDone] = useState<Record<string, boolean>>({});
  const [writeError, setWriteError] = useState<string | null>(null);

  const merged = useMemo(
    () => (scope ? mergeScopeRows(list.rows, documentsInScope(documents, scope)) : []),
    [list.rows, documents, scope],
  );
  const model = useMemo(
    () => buildWorkListModel({ rows: merged, documents, people, sort, tab, pendingDone, scopeType: scope?.type ?? null, filter }),
    [merged, documents, people, sort, tab, pendingDone, scope?.type, filter],
  );
  const facets = useMemo<WorkListFilterFacet[]>(() => {
    const options = workFilterOptions(merged, documents, people);
    const facet = (id: keyof WorkFilter, label: string): WorkListFilterFacet => ({
      id,
      label,
      options: options[id],
      selected: filter[id],
      onChange: (selected) => setFilter((f) => ({ ...f, [id]: selected })),
    });
    return [facet('kind', 'Kind'), facet('owner', 'Owner'), facet('status', 'Status')];
  }, [merged, documents, people, filter]);

  const send = useCallback(async (write: PlannedWorkWrite) => {
    setWriteError(null);
    try {
      await patchDocumentWork(PLATFORM_API_URL, idToken, write.documentId, write.body);
    } catch (err) {
      const title = documents.find((d) => d.id === write.documentId)?.title || 'This item';
      const message = err instanceof Error ? err.message : String(err);
      setWriteError(`${title} was not updated — ${message}`);
      // A conflict means someone else moved it first; show what is true now.
      list.refresh();
    }
  }, [idToken, documents, list]);

  const toggleDone = useCallback((item: WorkListItem, done: boolean) => {
    const row = model.rowsById.get(item.id);
    if (!row || !scope) return;
    const write = planToggleDone(row, done, scope.scopeId);
    if (!write) return;
    setPendingDone((p) => ({ ...p, [item.id]: true }));
    void send(write).finally(() => setPendingDone((p) => {
      const { [item.id]: _gone, ...rest } = p;
      return rest;
    }));
  }, [model.rowsById, scope, send]);

  const reorder = useCallback((itemId: string, toGroupId: string, index: number) => {
    if (!scope) return;
    const write = planWorkReorder(model.items, model.rowsById, itemId, toGroupId, index, scope.scopeId, sort === 'priority' ? priorityTier : undefined);
    if (write) void send(write);
  }, [model.items, model.rowsById, scope, send, sort]);

  return {
    scope,
    model,
    rows: list.rows,
    rollup: list.rollup,
    loading: list.loading,
    error: list.error ?? null,
    refresh: list.refresh,
    sort,
    setSort,
    tab,
    setTab,
    filter,
    setFilter,
    facets,
    writeError,
    clearWriteError: () => setWriteError(null),
    toggleDone,
    reorder,
  };
}

export interface WorkListColumnProps {
  work: WorkColumnState;
  query: string;
  onQueryChange: (query: string) => void;
  currentId: string | null;
  onOpen: (documentId: string) => void;
  /** Writes are offered only when the viewer has a platform session. */
  canWrite: boolean;
}

/** The rail body in Status mode. The rail's own header carries "Work 11". */
export function WorkListColumn({ work, query, onQueryChange, currentId, onOpen, canWrite }: WorkListColumnProps) {
  if (!work.scope) {
    return (
      <WorkListView
        chrome="embedded"
        query={query}
        onQueryChange={onQueryChange}
        groups={[]}
        items={[]}
        emptyLabel="No document type here can hold work yet"
        data-testid="explorer-work-list"
      />
    );
  }
  return (
    <WorkListView
      chrome="embedded"
      query={query}
      onQueryChange={onQueryChange}
      sort={work.sort}
      sortOptions={WORK_SORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
      onSortChange={(value) => work.setSort(value as WorkSort)}
      filterFacets={work.facets}
      activeFilterCount={workFilterCount(work.filter)}
      onClearFilters={() => work.setFilter(EMPTY_WORK_FILTER)}
      groups={work.model.groups}
      items={work.model.items}
      currentId={currentId}
      onOpenItem={(item) => onOpen(item.id)}
      {...(canWrite ? { onToggleDone: work.toggleDone } : {})}
      // Reorder writes `rank`: the Manual order, and under Priority the order
      // within a priority (`planWorkReorder`'s tier). Updated and Title are
      // not orders a drag can write.
      {...(canWrite && (work.sort === 'rank' || work.sort === 'priority') ? { onReorder: work.reorder } : {})}
      loading={work.loading}
      error={work.error ?? work.writeError}
      onRetry={() => { work.clearWriteError(); work.refresh(); }}
      emptyLabel="Nothing in this scope yet"
      storageKey={`documents:work-groups:${work.scope.scopeId}`}
      data-testid="explorer-work-list"
    />
  );
}

export default WorkListColumn;
