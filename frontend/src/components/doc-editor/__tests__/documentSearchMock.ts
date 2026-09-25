// A stand-in for realtime-modules' `useDocumentSearch` in the DocumentListPage
// tests: it answers from the documents the test hands over (title substring,
// newest first) and records what the page asked for. The real hook and its
// server are tested in their own repos.
import type { DocumentInfo } from '../DocumentListPage';

export const searchState: { docs: DocumentInfo[]; calls: Array<Record<string, unknown>> } = { docs: [], calls: [] };

export function setSearchDocs(docs: DocumentInfo[]): void {
  searchState.docs = docs;
  searchState.calls = [];
}

export function fakeUseDocumentSearch(opts: { query: string; sort?: string; filters?: Record<string, unknown> }) {
  searchState.calls.push(opts as Record<string, unknown>);
  const q = opts.query.trim().toLowerCase();
  const items = searchState.docs
    .filter((d) => !q || (d.title || '').toLowerCase().includes(q))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.type === 'presentation' ? 'presentation' as const : 'page' as const,
      type: d.type,
      summary: d.description ?? null,
      folderId: null,
      folderName: null,
      ownerId: d.createdBy,
      ownerName: d.createdByName ?? null,
      updatedAt: d.updatedAt,
    }));
  return {
    items,
    total: items.length,
    libraryTotal: searchState.docs.length,
    facets: { kinds: [], owners: [{ id: 'u-1', name: 'Zoe', count: 1 }], folders: [] },
    settledQuery: opts.query,
    loading: false,
    loadingMore: false,
    hasMore: false,
    loadMore: () => {},
    refresh: () => {},
  };
}

/** Open a row's ⋯ menu and hand back its panel. */
export function rowMenuTrigger(id: string): HTMLElement {
  const el = document.querySelector(`[data-testid="document-result-row"][data-id="${id}"] [aria-haspopup="menu"]`);
  if (!el) throw new Error(`no menu trigger for ${id}`);
  return el as HTMLElement;
}
