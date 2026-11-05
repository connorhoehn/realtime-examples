// frontend/src/components/doc-editor/explorer/workListModel.ts
//
// The Status view of the explorer rail (PLAN §1.3–1.4): which scope the Work
// column shows, how the platform's work rows and the documents in that scope
// become `WorkListView` groups and items, and what a tick or a drag writes.
//
// Pure, so the arithmetic is testable without a socket or a tree.
//
// ## Scope
//
// A scope is a parent document (its children are the work) or a document type
// (`type:<type>`). The open document's parent wins; a root document's scope is
// its type. `GET /api/document-work?scope=` lists only rows that were written
// with that `scopeId`, so a document in the scope that nobody has planned has
// no row at all. Those are added here as untracked rows and sit under
// "Not planned" — never "Next up" (PLAN §1.4).
//
// ## Writes
//
// A drag writes `rank` (a base-62 fractional index between the new
// neighbours) and, across groups, `status` too; into "Not planned" it clears
// `status`. A write to an untracked document also sets `scopeId`, so the row
// appears in this scope's list from then on. Every write names the revision
// it was planned against (`expectedRevision`), 0 for an untracked row.

import {
  groupWorkRows,
  WORK_STATUS_LABEL,
  type WorkGroupKey,
  type WorkListRow,
  type WorkPatchBody,
  type WorkStatus,
} from '@connorhoehn/realtime-modules/client';
import type { ChipTone } from '@connorhoehn/ui-components/shared';
import type {
  WorkListChip,
  WorkListGroup,
  WorkListItem,
  WorkListPerson,
  WorkListSignal,
} from '@connorhoehn/ui-components/shared';
import type { DocumentInfo } from '../DocumentListPage';

// ---------------------------------------------------------------------------
// Ranks
// ---------------------------------------------------------------------------

/** The platform's rank alphabet (`/^[0-9A-Za-z]{1,64}$/`), in string order. */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const RANK_RE = /^[0-9A-Za-z]{1,64}$/;

/**
 * A rank strictly between `before` and `after` (either may be absent), in
 * JavaScript string order — the order the platform and `groupWorkRows` sort
 * by. `null` when no such string exists within 64 characters (for example
 * nothing sorts before "0"); the caller then leaves the order alone.
 */
export function rankBetween(before?: string | null, after?: string | null): string | null {
  const lo = before && RANK_RE.test(before) ? before : '';
  let hi: string | null = after && RANK_RE.test(after) ? after : null;
  if (hi !== null && lo && lo >= hi) return null;
  let out = '';
  for (let i = 0; i < 64; i += 1) {
    const ca = i < lo.length ? DIGITS.indexOf(lo[i]!) : 0;
    const cb = hi !== null ? (i < hi.length ? DIGITS.indexOf(hi[i]!) : -1) : DIGITS.length;
    if (cb === -1) return null; // `hi` is a prefix of what we built: nothing fits below it
    if (ca === cb) {
      out += DIGITS[ca];
      continue;
    }
    const mid = Math.floor((ca + cb) / 2);
    if (mid > ca) {
      const candidate = out + DIGITS[mid];
      // Past the end of `lo` a bare "0" would equal lo's padding; mid > ca rules that out.
      return candidate;
    }
    // Adjacent digits: keep lo's digit and look for room after it, unbounded above.
    out += DIGITS[ca];
    hi = null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

const TYPE_SCOPE_KEY = /^[A-Za-z0-9_-]{1,64}$/;

export interface WorkScope {
  /** What the platform calls it: a parent document id, or `type:<type>`. */
  scopeId: string;
  /** The parent document, for a document scope. */
  scopeDocId: string | null;
  /** The type, for a type scope. */
  type: string | null;
}

/** `type:<type>` when the type can be a platform scope; `null` otherwise (spaces, empty). */
export function typeScopeId(type: string | null | undefined): string | null {
  const key = (type ?? '').trim();
  return key && TYPE_SCOPE_KEY.test(key) ? `type:${key}` : null;
}

/**
 * The scope the Work column shows. The open document's parent, when it has one
 * in the list; otherwise the open document's type. With nothing open, the
 * scope last shown (while it still exists), else the type of the most
 * recently updated document that has a usable type.
 */
export function workScopeFor(
  documents: readonly DocumentInfo[],
  openDocumentId: string | null,
  /** The scope last shown, so closing a document does not jump elsewhere. */
  remembered?: string | null,
): WorkScope | null {
  const open = openDocumentId ? documents.find((d) => d.id === openDocumentId) : undefined;
  if (open?.parentId && documents.some((d) => d.id === open.parentId)) {
    return { scopeId: open.parentId, scopeDocId: open.parentId, type: null };
  }
  if (open) {
    const id = typeScopeId(open.type);
    if (id) return { scopeId: id, scopeDocId: null, type: open.type.trim() };
  }
  if (remembered) {
    if (documents.some((d) => d.id === remembered && documents.some((c) => c.parentId === d.id))) {
      return { scopeId: remembered, scopeDocId: remembered, type: null };
    }
    const type = remembered.startsWith('type:') ? remembered.slice('type:'.length) : null;
    if (type && documents.some((d) => (d.type ?? '').trim() === type)) return { scopeId: remembered, scopeDocId: null, type };
  }
  const newest = [...documents]
    .filter((d) => typeScopeId(d.type))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return newest ? { scopeId: typeScopeId(newest.type)!, scopeDocId: null, type: newest.type.trim() } : null;
}

/** The documents that belong to a scope whether or not anyone planned them. */
export function documentsInScope(documents: readonly DocumentInfo[], scope: WorkScope): DocumentInfo[] {
  if (scope.scopeDocId) return documents.filter((d) => d.parentId === scope.scopeDocId);
  return documents.filter((d) => (d.type ?? '').trim() === scope.type);
}

/**
 * The platform's rows plus an untracked row for every document in the scope
 * the platform has none for. Untracked rows carry no status, so they group
 * under "Not planned".
 */
export function mergeScopeRows(rows: readonly WorkListRow[], inScope: readonly DocumentInfo[]): WorkListRow[] {
  const known = new Set(rows.map((r) => r.documentId));
  const untracked: WorkListRow[] = inScope
    .filter((d) => !known.has(d.id))
    .map((d) => ({
      documentId: d.id,
      organizationId: '',
      criteria: {},
      links: {},
      fieldRevisions: {},
      revision: 0,
      updatedAt: d.updatedAt,
      updatedBy: '',
      tracked: false,
    }));
  return [...rows, ...untracked];
}

// ---------------------------------------------------------------------------
// Rows → WorkListView
// ---------------------------------------------------------------------------

/** Run statuses that mean an agent is working now. Anything else is settled. */
const LIVE_RUN = new Set(['pending', 'queued', 'dispatching', 'running', 'started', 'in_progress', 'awaiting_approval', 'paused']);

export function isLiveRun(status: string | null | undefined): boolean {
  return !!status && LIVE_RUN.has(status);
}

const GROUP_EMPTY: Record<WorkGroupKey, string> = {
  next: 'Nothing up next',
  in_progress: 'Nothing in progress',
  in_review: 'Nothing in review',
  done: 'Nothing done yet',
  not_planned: 'Everything here is planned',
};

export type WorkSort = 'rank' | 'priority' | 'updated' | 'title';

/** Priority reads highest first (urgent → low); within a priority, the manual order. */
export const WORK_SORT_OPTIONS: ReadonlyArray<{ value: WorkSort; label: string }> = [
  { value: 'priority', label: 'Priority ↓' },
  { value: 'rank', label: 'Manual order' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'title', label: 'Title A–Z' },
];

export const DEFAULT_WORK_SORT: WorkSort = 'priority';

/** The priority tier a row sorts in; rows without one sort last. */
export function priorityTier(row: Pick<WorkListRow, 'priority'>): number {
  return PRIORITY_ORDER[row.priority ?? ''] ?? 9;
}

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------

/**
 * The Work column's filter. Each list is an OR within the facet; facets AND
 * together; an empty list does not narrow. `kind` is the document type,
 * `owner` a person id (or `UNASSIGNED`), `status` a group key.
 *
 * Client-side over the scope's own read: `GET /api/document-work?scope=`
 * already returns one scope (a parent document's children or one type), and
 * the header's numbers must stay the whole scope's — so the filter narrows
 * only what is drawn, never the read. See the NFR doc row on scope size.
 */
export interface WorkFilter {
  kind: string[];
  owner: string[];
  status: string[];
}

export const EMPTY_WORK_FILTER: WorkFilter = { kind: [], owner: [], status: [] };
export const UNASSIGNED = '__unassigned__';

export function workFilterCount(filter: WorkFilter): number {
  return (filter.kind.length ? 1 : 0) + (filter.owner.length ? 1 : 0) + (filter.status.length ? 1 : 0);
}

function kindOf(row: WorkListRow, byId: ReadonlyMap<string, DocumentInfo>): string {
  return (byId.get(row.documentId)?.type ?? '').trim();
}

function passes(row: WorkListRow, filter: WorkFilter, byId: ReadonlyMap<string, DocumentInfo>): boolean {
  if (filter.kind.length && !filter.kind.includes(kindOf(row, byId))) return false;
  if (filter.owner.length && !filter.owner.includes(row.ownerId ?? UNASSIGNED)) return false;
  if (filter.status.length && !filter.status.includes(row.status ?? 'not_planned')) return false;
  return true;
}

export interface WorkFilterOption {
  value: string;
  label: string;
  count: number;
}

/** What each facet can be narrowed to, from the scope's rows (with counts). */
export function workFilterOptions(
  rows: readonly WorkListRow[],
  documents: readonly DocumentInfo[],
  people: Readonly<Record<string, { name: string }>>,
): { kind: WorkFilterOption[]; owner: WorkFilterOption[]; status: WorkFilterOption[] } {
  const byId = new Map(documents.map((d) => [d.id, d]));
  const tally = (key: (r: WorkListRow) => string, label: (k: string) => string): WorkFilterOption[] => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
    return [...counts].map(([value, count]) => ({ value, label: label(value), count }));
  };
  const kind = tally((r) => kindOf(r, byId), (k) => (k ? k.charAt(0).toUpperCase() + k.slice(1) : 'Untyped'))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const owner = tally((r) => r.ownerId ?? UNASSIGNED, (k) => (k === UNASSIGNED ? 'Unassigned' : people[k]?.name ?? k))
    .sort((a, b) => (a.value === UNASSIGNED ? 1 : b.value === UNASSIGNED ? -1 : a.label.localeCompare(b.label)));
  const order = ['next', 'in_progress', 'in_review', 'done', 'not_planned'];
  const status = tally((r) => r.status ?? 'not_planned', (k) => WORK_STATUS_LABEL[k as WorkGroupKey] ?? k)
    .sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
  return { kind, owner, status };
}

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export type WorkTab = 'work' | 'decisions' | 'agents';

export interface WorkListModelInput {
  rows: readonly WorkListRow[];
  documents: readonly DocumentInfo[];
  /** Person id → name and photo, from whatever the host knows. */
  people: Readonly<Record<string, { name: string; avatarUrl?: string }>>;
  sort?: WorkSort;
  tab?: WorkTab;
  /** documentId → a done toggle is in flight. */
  pendingDone?: Readonly<Record<string, boolean>>;
  /** A type scope's type: every row is that type, so the chip would say nothing. */
  scopeType?: string | null;
  /** Narrows the drawn items; counts stay the whole scope's. */
  filter?: WorkFilter;
}

export interface WorkListModel {
  groups: WorkListGroup[];
  items: WorkListItem[];
  /** documentId → the row it came from. */
  rowsById: Map<string, WorkListRow>;
  /** Tab counts: every decided-by link, and rows with a live run. */
  counts: { work: number; decisions: number; agents: number };
}

function typeChip(type: string | undefined): WorkListChip | null {
  const label = (type ?? '').trim();
  if (!label) return null;
  const tone: ChipTone = /bug/i.test(label) ? 'danger' : 'neutral';
  return { label: label.charAt(0).toUpperCase() + label.slice(1), tone };
}

function signalFor(row: WorkListRow): WorkListSignal | null {
  if (row.activeRun && isLiveRun(row.activeRun.status)) return { state: 'running', label: 'Agent running' };
  if (row.lifecycleStatus === 'in_review') return { state: 'review', label: 'Awaiting review' };
  if (row.lifecycleStatus === 'changes_requested') return { state: 'review', label: 'Changes requested' };
  return null;
}

function decidedBy(row: WorkListRow): number {
  return Object.values(row.links ?? {}).filter((l) => l.relation === 'decided-by').length;
}

export function buildWorkListModel(input: WorkListModelInput): WorkListModel {
  const byId = new Map(input.documents.map((d) => [d.id, d]));
  const rowsById = new Map(input.rows.map((r) => [r.documentId, r]));
  const tab = input.tab ?? 'work';
  const counts = {
    work: input.rows.length,
    decisions: input.rows.reduce((n, r) => n + decidedBy(r), 0),
    agents: input.rows.filter((r) => r.activeRun && isLiveRun(r.activeRun.status)).length,
  };
  const filter = input.filter ?? EMPTY_WORK_FILTER;
  const shown = input.rows.filter((r) =>
    (tab === 'decisions' ? decidedBy(r) > 0 : tab === 'agents' ? !!(r.activeRun && isLiveRun(r.activeRun.status)) : true)
    && passes(r, filter, byId),
  );
  // The chip marks the exception: the scope's most common kind (a story, in
  // a backlog of stories) goes unlabelled, so a Bug stands out.
  const kindCounts = new Map<string, number>();
  for (const r of input.rows) {
    const k = kindOf(r, byId);
    if (k) kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
  }
  const usual = input.scopeType ?? [...kindCounts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const grouped = groupWorkRows(shown, { includeEmpty: true });
  const sort = input.sort ?? 'rank';
  const titleOf = (r: WorkListRow) => byId.get(r.documentId)?.title || 'Untitled';
  const ordered = (rows: WorkListRow[]): WorkListRow[] => {
    if (sort === 'rank') return rows; // groupWorkRows already sorts by rank
    const copy = [...rows];
    if (sort === 'title') copy.sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    if (sort === 'updated') copy.sort((a, b) => (byId.get(b.documentId)?.updatedAt ?? b.updatedAt).localeCompare(byId.get(a.documentId)?.updatedAt ?? a.updatedAt));
    if (sort === 'priority') copy.sort((a, b) => priorityTier(a) - priorityTier(b)); // stable: rank within a tier
    return copy;
  };

  const groups: WorkListGroup[] = grouped.map((g) => ({
    id: g.key,
    title: WORK_STATUS_LABEL[g.key],
    emptyLabel: GROUP_EMPTY[g.key],
    // Done and Not planned are long tails; the column opens on what is moving.
    defaultOpen: g.key !== 'done' && g.key !== 'not_planned',
  }));
  const items: WorkListItem[] = grouped.flatMap((g) =>
    ordered(g.rows).map((row) => {
      const doc = byId.get(row.documentId);
      const person = row.ownerId ? input.people[row.ownerId] : undefined;
      const owner: WorkListPerson | null = row.ownerId
        ? { id: row.ownerId, name: person?.name ?? row.ownerId, ...(person?.avatarUrl ? { avatarUrl: person.avatarUrl } : {}) }
        : null;
      const chip = usual && (doc?.type ?? '').trim() === usual ? null : typeChip(doc?.type);
      return {
        id: row.documentId,
        groupId: g.key,
        title: doc?.title || 'Untitled',
        done: row.status === 'done',
        ...(input.pendingDone?.[row.documentId] ? { donePending: true } : {}),
        points: typeof row.points === 'number' ? row.points : null,
        owner,
        ...(chip ? { chips: [chip] } : {}),
        signal: signalFor(row),
      };
    }),
  );
  return { groups, items, rowsById, counts };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface PlannedWorkWrite {
  documentId: string;
  body: WorkPatchBody;
}

function scopeFields(row: WorkListRow, scopeId: string): { scopeId?: string } {
  return row.scopeId === scopeId ? {} : { scopeId };
}

/**
 * A drop at `index` of `toGroupId` (the item's final position there). `null`
 * when nothing would change. `items` is the list as drawn, in order.
 */
export function planWorkReorder(
  items: readonly WorkListItem[],
  rowsById: ReadonlyMap<string, WorkListRow>,
  itemId: string,
  toGroupId: string,
  index: number,
  scopeId: string,
  /**
   * The drawn order's outer key when it is not rank alone (Priority: the
   * priority tier). Rank then orders only within a tier, so the new rank is
   * taken between the nearest neighbours that share the moved row's tier.
   */
  tierOf?: (row: WorkListRow) => number,
): PlannedWorkWrite | null {
  const row = rowsById.get(itemId);
  if (!row) return null;
  const from = items.find((i) => i.id === itemId);
  const siblings = items.filter((i) => i.groupId === toGroupId && i.id !== itemId);
  const clamped = Math.max(0, Math.min(index, siblings.length));
  const sameTier = (id: string): boolean => {
    if (!tierOf) return true;
    const other = rowsById.get(id);
    return !!other && tierOf(other) === tierOf(row);
  };
  let b = clamped - 1;
  while (tierOf && b >= 0 && !sameTier(siblings[b]!.id)) b -= 1;
  let a = clamped;
  while (tierOf && a < siblings.length && !sameTier(siblings[a]!.id)) a += 1;
  const before = b >= 0 ? rowsById.get(siblings[b]!.id)?.rank : undefined;
  const after = a < siblings.length ? rowsById.get(siblings[a]!.id)?.rank : undefined;
  const sameGroup = from?.groupId === toGroupId;
  if (sameGroup) {
    const currentIndex = items.filter((i) => i.groupId === toGroupId).findIndex((i) => i.id === itemId);
    if (currentIndex === clamped) return null;
  }
  // A neighbour with no rank sorts last; ranking between it and anything is
  // meaningless, so rank only against the ranked neighbour.
  const rank = rankBetween(before ?? null, after ?? null) ?? rankBetween(before ?? null, null);
  const set: NonNullable<WorkPatchBody['set']> = { ...(rank ? { rank } : {}), ...scopeFields(row, scopeId) };
  if (!sameGroup) set.status = toGroupId === 'not_planned' ? null : (toGroupId as WorkStatus);
  if (Object.keys(set).length === 0) return null;
  return { documentId: itemId, body: { expectedRevision: row.revision, set } };
}

/** A checkbox tick: done, or back to Next up. */
export function planToggleDone(row: WorkListRow, done: boolean, scopeId: string): PlannedWorkWrite | null {
  const next: WorkStatus = done ? 'done' : 'next';
  if (row.status === next) return null;
  return { documentId: row.documentId, body: { expectedRevision: row.revision, set: { status: next, ...scopeFields(row, scopeId) } } };
}
