import { describe, expect, it } from 'vitest';
import type { WorkListRow } from '@connorhoehn/realtime-modules/client';
import {
  buildWorkListModel,
  documentsInScope,
  mergeScopeRows,
  planToggleDone,
  planWorkReorder,
  priorityTier,
  rankBetween,
  UNASSIGNED,
  workFilterOptions,
  typeScopeId,
  workScopeFor,
} from '../workListModel';
import type { DocumentInfo } from '../../DocumentListPage';

const doc = (id: string, extra: Partial<DocumentInfo> = {}): DocumentInfo => ({
  id, title: id.toUpperCase(), type: 'page', status: 'draft', createdBy: 'dev-connor',
  createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-20T00:00:00Z', icon: '', ...extra,
});
const row = (documentId: string, extra: Partial<WorkListRow> = {}): WorkListRow => ({
  documentId, organizationId: 'org', criteria: {}, links: {}, fieldRevisions: {}, revision: 1,
  updatedAt: '2026-09-20T00:00:00Z', updatedBy: 'x', tracked: true, ...extra,
});

describe('rankBetween', () => {
  it('lands strictly between two ranks, in string order, within the platform alphabet', () => {
    const cases: Array<[string | null, string | null]> = [[null, null], ['a', 'b'], ['n', 'nn'], ['a', 'a1'], [null, 'n'], ['n', null], ['az', 'b'], ['0V', '0W']];
    for (const [lo, hi] of cases) {
      const r = rankBetween(lo, hi)!;
      expect(r).toMatch(/^[0-9A-Za-z]{1,64}$/);
      if (lo) expect(r > lo).toBe(true);
      if (hi) expect(r < hi).toBe(true);
    }
  });
  it('says when nothing fits', () => {
    expect(rankBetween(null, '0')).toBeNull();
    expect(rankBetween('b', 'a')).toBeNull();
  });
});

describe('work scope', () => {
  const docs = [doc('parent', { updatedAt: '2026-09-01T00:00:00Z' }), doc('child', { parentId: 'parent' }), doc('note', { type: 'Meeting Notes', updatedAt: '2026-09-22T00:00:00Z' })];
  it('uses the open document’s parent, then its type, then the newest usable type', () => {
    expect(workScopeFor(docs, 'child')).toEqual({ scopeId: 'parent', scopeDocId: 'parent', type: null });
    expect(workScopeFor(docs, 'parent')).toEqual({ scopeId: 'type:page', scopeDocId: null, type: 'page' });
    // "Meeting Notes" cannot be a platform scope (spaces), so nothing-open falls to "page".
    expect(workScopeFor(docs, null)?.scopeId).toBe('type:page');
    expect(typeScopeId('Meeting Notes')).toBeNull();
  });
  it('adds an untracked row for every document in scope the platform has none for', () => {
    const scope = { scopeId: 'parent', scopeDocId: 'parent', type: null };
    const merged = mergeScopeRows([row('child', { status: 'next' })], documentsInScope([...docs, doc('child2', { parentId: 'parent' })], scope));
    expect(merged.map((r) => [r.documentId, r.tracked, r.status ?? null])).toEqual([['child', true, 'next'], ['child2', false, null]]);
  });
});

describe('buildWorkListModel', () => {
  const docs = [doc('a', { type: 'bug' }), doc('b'), doc('c'), doc('d')];
  const rows = [
    row('a', { status: 'next', rank: 'b', points: 5, ownerId: 'dev-layla' }),
    row('b', { status: 'next', rank: 'a' }),
    row('c', { status: 'in_progress', activeRun: { runId: 'r', pipelineId: 'p', status: 'running' }, links: { l1: { id: 'l1', documentId: 'z', relation: 'decided-by' } as never } }),
    row('d', { tracked: false, revision: 0 }),
  ];
  const model = buildWorkListModel({ rows, documents: docs, people: { 'dev-layla': { name: 'Layla Hassan' } } });
  it('groups by status in order, ranked, with untracked rows under Not planned', () => {
    expect(model.groups.map((g) => g.id)).toEqual(['next', 'in_progress', 'in_review', 'done', 'not_planned']);
    expect(model.items.map((i) => [i.id, i.groupId])).toEqual([['b', 'next'], ['a', 'next'], ['c', 'in_progress'], ['d', 'not_planned']]);
  });
  it('fills points, owner, the type chip and the agent signal from real fields only', () => {
    const a = model.items.find((i) => i.id === 'a')!;
    expect(a).toMatchObject({ points: 5, owner: { id: 'dev-layla', name: 'Layla Hassan' }, chips: [{ label: 'Bug', tone: 'danger' }], signal: null });
    expect(model.items.find((i) => i.id === 'b')).toMatchObject({ points: null, owner: null });
    expect(model.items.find((i) => i.id === 'c')?.signal).toEqual({ state: 'running', label: 'Agent running' });
    expect(model.counts).toEqual({ work: 4, decisions: 1, agents: 1 });
  });
  it('narrows to the Agents tab', () => {
    const agents = buildWorkListModel({ rows, documents: docs, people: {}, tab: 'agents' });
    expect(agents.items.map((i) => i.id)).toEqual(['c']);
  });

  it('plans a drag: rank between the new neighbours, status across groups, scope for an untracked row', () => {
    // b(a) a(b) in Next up; move b below a.
    expect(planWorkReorder(model.items, model.rowsById, 'b', 'next', 1, 'type:page')).toEqual({
      documentId: 'b', body: { expectedRevision: 1, set: { rank: expect.any(String), scopeId: 'type:page' } },
    });
    const intoProgress = planWorkReorder(model.items, model.rowsById, 'd', 'in_progress', 0, 'type:page')!;
    expect(intoProgress.body).toMatchObject({ expectedRevision: 0, set: { status: 'in_progress', scopeId: 'type:page' } });
    expect(intoProgress.body.set!.rank! < 'n').toBe(true);
    expect(planWorkReorder(model.items, model.rowsById, 'a', 'not_planned', 0, 'type:page')!.body.set).toMatchObject({ status: null });
    // Dropped where it already is: nothing to write.
    expect(planWorkReorder(model.items, model.rowsById, 'b', 'next', 0, 'type:page')).toBeNull();
  });
  it('plans a tick: done, or back to Next up; nothing when already there', () => {
    expect(planToggleDone(rows[0]!, true, 'type:page')?.body.set).toEqual({ status: 'done', scopeId: 'type:page' });
    expect(planToggleDone({ ...rows[0]!, status: 'done', scopeId: 'type:page' }, false, 'type:page')?.body.set).toEqual({ status: 'next' });
    expect(planToggleDone({ ...rows[0]!, status: 'done' }, true, 'type:page')).toBeNull();
  });
});

describe('workScopeFor — remembered scope', () => {
  it('keeps the last scope while nothing is open, and drops it once it no longer exists', () => {
    const docs = [doc('p', { type: 'presentation', updatedAt: '2026-09-01T00:00:00Z' }), doc('n', { updatedAt: '2026-09-22T00:00:00Z' })];
    expect(workScopeFor(docs, null, 'type:presentation')?.scopeId).toBe('type:presentation');
    expect(workScopeFor(docs, null, 'type:bug')?.scopeId).toBe('type:page');
    expect(workScopeFor(docs, 'n', 'type:presentation')?.scopeId).toBe('type:page');
  });
});

describe('Work column sort, filter and chips (lane W3)', () => {
  const docs = [doc('s1', { type: 'story' }), doc('s2', { type: 'story' }), doc('s3', { type: 'story' }), doc('bug', { type: 'bug' })];
  const rows = [
    row('s1', { status: 'next', rank: 'a', priority: 'low', ownerId: 'dev-frank' }),
    row('s2', { status: 'next', rank: 'b', priority: 'high', ownerId: 'dev-carol' }),
    row('s3', { status: 'next', rank: 'c', priority: 'high' }),
    row('bug', { status: 'in_progress', rank: 'd', priority: 'urgent', ownerId: 'dev-frank' }),
  ];
  const people = { 'dev-frank': { name: 'Frank Davis' }, 'dev-carol': { name: 'Carol Johnson' } };

  it('sorts by priority highest first, keeping rank within a priority', () => {
    const m = buildWorkListModel({ rows, documents: docs, people, sort: 'priority' });
    expect(m.items.filter((i) => i.groupId === 'next').map((i) => i.id)).toEqual(['s2', 's3', 's1']);
  });
  it('labels only the exception kind: stories go unchipped, the bug keeps its chip', () => {
    const m = buildWorkListModel({ rows, documents: docs, people });
    expect(m.items.find((i) => i.id === 's1')?.chips).toBeUndefined();
    expect(m.items.find((i) => i.id === 'bug')?.chips).toEqual([{ label: 'Bug', tone: 'danger' }]);
  });
  it('filters by kind, owner and status (OR within, AND across) without touching the counts', () => {
    const byOwner = buildWorkListModel({ rows, documents: docs, people, filter: { kind: [], owner: ['dev-frank'], status: [] } });
    expect(byOwner.items.map((i) => i.id).sort()).toEqual(['bug', 's1']);
    expect(byOwner.counts.work).toBe(4);
    const both = buildWorkListModel({ rows, documents: docs, people, filter: { kind: ['story'], owner: ['dev-frank', UNASSIGNED], status: ['next'] } });
    expect(both.items.map((i) => i.id).sort()).toEqual(['s1', 's3']);
  });
  it('offers each facet’s values with counts', () => {
    const o = workFilterOptions(rows, docs, people);
    expect(o.kind).toEqual([{ value: 'story', label: 'Story', count: 3 }, { value: 'bug', label: 'Bug', count: 1 }]);
    expect(o.owner.map((x) => [x.label, x.count])).toEqual([['Carol Johnson', 1], ['Frank Davis', 2], ['Unassigned', 1]]);
    expect(o.status.map((x) => x.value)).toEqual(['next', 'in_progress']);
  });
  it('under Priority, a drag ranks between neighbours of the same priority only', () => {
    const m = buildWorkListModel({ rows, documents: docs, people, sort: 'priority' });
    // Drawn Next up: s2(high,b) s3(high,c) s1(low,a). Move s3 to the top: rank below s2's "b".
    const w = planWorkReorder(m.items, m.rowsById, 's3', 'next', 0, 'scope', priorityTier)!;
    expect(w.body.set!.rank! < 'b').toBe(true);
    // Drop s2 after s1 (a low row): the only same-tier neighbour is s3 before it, so rank > "c".
    const w2 = planWorkReorder(m.items, m.rowsById, 's2', 'next', 2, 'scope', priorityTier)!;
    expect(w2.body.set!.rank! > 'c').toBe(true);
  });
});

describe('scope breadcrumbs (lane W3)', () => {
  it('reads plural type › folder chain › parent documents, nothing invented', async () => {
    const { scopeBreadcrumbs, pluralLabel } = await import('../ScopeHeaderBinding');
    const docs = [doc('scope', { type: 'initiative' })];
    const folderPath = {
      folders: [{ id: 'f1', name: 'Observability', parentFolderId: null }],
      folderOf: (id: string) => (id === 'scope' ? 'f1' : null),
    };
    expect(scopeBreadcrumbs(docs, 'scope', null, () => {}, folderPath).map((c) => c.label)).toEqual(['Initiatives', 'Observability']);
    expect(scopeBreadcrumbs(docs, 'scope', null, () => {}).map((c) => c.label)).toEqual(['Initiatives']);
    expect([pluralLabel('Story'), pluralLabel('Bug'), pluralLabel('Batch')]).toEqual(['Stories', 'Bugs', 'Batches']);
  });
});
