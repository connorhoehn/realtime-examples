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
import { ScopeHeader, type BreadcrumbItem, type DropdownMenuSection, type StatusPillTone } from '@connorhoehn/ui-components';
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

/** Type › ancestors › (the scope itself is the title, not a crumb). */
export function scopeBreadcrumbs(
  documents: readonly DocumentInfo[],
  scopeDocId: string | null,
  type: string | null,
  onOpen: (id: string) => void,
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
  const rootType = (chain[0] ?? byId.get(scopeDocId))?.type ?? type ?? '';
  return [
    { label: typeLabel(rootType) },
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
}

export function ScopeHeaderBinding({ work, documents, idToken, people, onOpen, menu }: ScopeHeaderBindingProps) {
  const scope = work.scope;
  const scopeDocId = scope?.scopeDocId ?? null;
  const own = useDocumentWork(scopeDocId, { apiBaseUrl: PLATFORM_API_URL, idToken, enabled: !!scopeDocId });
  const scopeDoc = scopeDocId ? documents.find((d) => d.id === scopeDocId) : undefined;

  const breadcrumbs = useMemo(
    () => (scope ? scopeBreadcrumbs(documents, scope.scopeDocId, scope.type, onOpen) : []),
    [documents, scope, onOpen],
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
