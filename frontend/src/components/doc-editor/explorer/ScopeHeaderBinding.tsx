// frontend/src/components/doc-editor/explorer/ScopeHeaderBinding.tsx
//
// The band over the rail, the pane and the aside in the Status view (PLAN
// §1.3): library `ScopeHeader` fed from the same Work read as the column
// (`useWorkColumn`), plus the scope document's own work row for its status and
// owner (`useDocumentWork`).
//
// Nothing is drawn without data. "18 / 52 points delivered" needs points on a
// child; "$1.46 spent" needs a run that recorded a cost (the platform omits
// `spentUsd` otherwise); the owner needs an owner. The mockup's allocation,
// SMEs and repo link have no backend and are not drawn (PLAN §4 risk 1).

import { useMemo } from 'react';
import { useDocumentWork, WORK_STATUS_LABEL, type WorkStatus } from '@connorhoehn/realtime-modules/client';
import { ScopeHeader } from '@connorhoehn/ui-components/shared';
import {
  type BreadcrumbItem,
  type DropdownMenuSection,
  type StatusPillTone,
} from '@connorhoehn/ui-components/shared';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import type { DocumentInfo } from '../DocumentListPage';
import type { WorkColumnState } from './WorkListColumn';
import type { WorkTab } from './workListModel';

const STATUS_TONE: Record<WorkStatus, StatusPillTone> = {
  next: 'neutral',
  in_progress: 'info',
  in_review: 'warning',
  done: 'success',
};

/** "Meeting notes" from "meeting-notes" / "page" → "Page". */
export function typeLabel(type: string): string {
  const words = type.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Untyped';
}

/** "Initiative" → "Initiatives", "Story" → "Stories". The crumb names the collection. */
export function pluralLabel(label: string): string {
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/i.test(label)) return `${label}es`;
  return `${label}s`;
}

/** Where a document is filed: its folder, and that folder's parents, outermost first. */
export interface ScopeFolderPath {
  folders: ReadonlyArray<{ id: string; name: string; parentFolderId: string | null }>;
  /** documentId → folderId. */
  folderOf: (documentId: string) => string | null | undefined;
}

function folderChain(path: ScopeFolderPath | undefined, documentId: string): string[] {
  const folderId = path?.folderOf(documentId);
  if (!path || !folderId) return [];
  const byId = new Map(path.folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id: string | null = folderId; id && byId.has(id) && !seen.has(id); id = byId.get(id)!.parentFolderId) {
    seen.add(id);
    names.unshift(byId.get(id)!.name);
  }
  return names;
}

/**
 * Types › folders › ancestors (the scope itself is the title, not a crumb):
 * "Initiatives › Observability". Only what the data has — the type of the
 * outermost document, the folder that document is filed in, then any parent
 * documents; no invented section above them.
 */
export function scopeBreadcrumbs(
  documents: readonly DocumentInfo[],
  scopeDocId: string | null,
  type: string | null,
  onOpen: (id: string) => void,
  folderPath?: ScopeFolderPath,
): BreadcrumbItem[] {
  if (!scopeDocId) return [{ label: 'Documents' }];
  const byId = new Map(documents.map((d) => [d.id, d]));
  const chain: DocumentInfo[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(scopeDocId)?.parentId ? byId.get(byId.get(scopeDocId)!.parentId!) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  const root = chain[0] ?? byId.get(scopeDocId);
  const rootType = root?.type ?? type ?? '';
  return [
    { label: pluralLabel(typeLabel(rootType)) },
    ...(root ? folderChain(folderPath, root.id).map((name) => ({ label: name })) : []),
    ...chain.map((d) => ({ label: d.title || 'Untitled', onClick: () => onOpen(d.id) })),
  ];
}

export interface ScopeHeaderBindingProps {
  work: WorkColumnState;
  documents: readonly DocumentInfo[];
  idToken: string | null;
  people: Readonly<Record<string, { name: string; avatarUrl?: string }>>;
  onOpen: (documentId: string) => void;
  /** The scope document's row menu (rename, share, move), when it is a document. */
  menu?: DropdownMenuSection[] | null;
  /** Where documents are filed, for the crumb trail. */
  folderPath?: ScopeFolderPath;
}

export function ScopeHeaderBinding({ work, documents, idToken, people, onOpen, menu, folderPath }: ScopeHeaderBindingProps) {
  const scope = work.scope;
  const scopeDocId = scope?.scopeDocId ?? null;
  const own = useDocumentWork(scopeDocId, { apiBaseUrl: PLATFORM_API_URL, idToken, enabled: !!scopeDocId });
  const scopeDoc = scopeDocId ? documents.find((d) => d.id === scopeDocId) : undefined;

  const breadcrumbs = useMemo(
    () => (scope ? scopeBreadcrumbs(documents, scope.scopeDocId, scope.type, onOpen, folderPath) : []),
    [documents, scope, onOpen, folderPath],
  );
  if (!scope) return null;

  const title = scopeDoc ? scopeDoc.title || 'Untitled' : typeLabel(scope.type ?? '');
  const status = own.work?.status ? { label: WORK_STATUS_LABEL[own.work.status], tone: STATUS_TONE[own.work.status] } : null;
  const ownerId = own.work?.ownerId;
  const owner = ownerId ? people[ownerId] : undefined;
  const rollup = work.rollup;
  const tabs: Array<{ id: WorkTab; label: string; count?: number }> = [
    { id: 'work', label: 'Work', count: work.model.counts.work },
    { id: 'decisions', label: 'Decisions', count: work.model.counts.decisions },
    { id: 'agents', label: 'Agents', count: work.model.counts.agents },
  ];

  return (
    <ScopeHeader
      breadcrumbs={breadcrumbs}
      title={title}
      status={status}
      progress={rollup && rollup.pointsTotal > 0 ? { done: rollup.pointsDone, total: rollup.pointsTotal } : null}
      spentUsd={typeof rollup?.spentUsd === 'number' ? rollup.spentUsd : null}
      people={ownerId ? [{ label: 'Owner', people: [{ id: ownerId, name: owner?.name ?? ownerId, ...(owner?.avatarUrl ? { avatarUrl: owner.avatarUrl } : {}) }] }] : []}
      menu={menu ?? null}
      menuLabel={`More for ${title}`}
      tabs={tabs}
      activeTab={work.tab}
      onTabChange={(id) => work.setTab(id as WorkTab)}
      data-testid="explorer-scope-header"
    />
  );
}

export default ScopeHeaderBinding;
