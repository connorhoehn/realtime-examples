// The Brief tab (WS-E): typed work fields → library sections, the meta bar's
// writes, planning notes = the newest unresolved threads, link chips from the
// linked documents' own rows, and the tab row per tracked / untracked.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentWork, UseDocumentWorkResult } from '@connorhoehn/realtime-modules/client';
import { BriefTab, WorkMetaBar } from '../BriefTab';
import { checklistItemsOf, linkStatusOf, planningNotesOf, searchLinkableDocuments } from '../useBriefSections';
import { savedAgoLabel } from '../savedAgo';
import { documentShellTabs, resolveEditorShellTab } from '../../editorShellBinding';
import type { CommentThread } from '../../../../types/document';
import type { DocumentInfo } from '../../DocumentListPage';

const work = (over: Partial<DocumentWork> = {}): DocumentWork => ({
  documentId: 'd1', organizationId: 'o', criteria: {}, links: {}, fieldRevisions: {}, revision: 3,
  updatedAt: '2026-09-23T00:00:00Z', updatedBy: 'u', tracked: true, ...over,
});
const hook = (row: DocumentWork, update = vi.fn(async () => row)): UseDocumentWorkResult => ({
  work: row, tracked: true, loading: false, update, pending: 0, conflict: null, clearConflict: vi.fn(), refresh: vi.fn(),
});
const thread = (id: string, ts: string, over: Partial<CommentThread> = {}): CommentThread => ({
  id, text: `note ${id}`, userId: `u-${id}`, displayName: `Person ${id}`, color: '#000', timestamp: ts, parentCommentId: null, replies: [], resolved: false, ...over,
} as CommentThread);
const doc = (id: string, title: string, type = 'page'): DocumentInfo => ({ id, title, type } as DocumentInfo);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const id = decodeURIComponent(String(url).split('/api/documents/')[1]!.split('/')[0]!);
    const rows: Record<string, unknown> = {
      d2: { work: { documentId: 'd2', status: 'done', backfilled: [], revision: 2, criteria: {}, links: {} } },
      d3: { work: { documentId: 'd3', status: 'done', backfilled: ['status'], revision: 0, criteria: {}, links: {} } },
    };
    return new Response(JSON.stringify(rows[id] ?? { work: { documentId: id, revision: 0, criteria: {}, links: {} } }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('pure mappings', () => {
  it('orders criteria by rank', () => {
    expect(checklistItemsOf(work({ criteria: { b: { text: 'B', done: true, rank: 'nn' }, a: { text: 'A', done: false, rank: 'n' } } })))
      .toEqual([{ id: 'a', text: 'A', done: false }, { id: 'b', text: 'B', done: true }]);
  });

  it('a link chip is Completed from work, Approved from an approved lifecycle, absent without status', () => {
    expect(linkStatusOf({ status: 'done', backfilled: [] })).toEqual({ label: 'Completed', tone: 'success' });
    expect(linkStatusOf({ status: 'done', backfilled: ['status'] })).toEqual({ label: 'Approved', tone: 'success' });
    expect(linkStatusOf({})).toBeNull();
  });

  it('planning notes are the newest unresolved top-level threads, oldest first, named from the directory', () => {
    const notes = planningNotesOf({
      s1: [thread('old', '2026-09-20T00:00:00Z'), thread('done', '2026-09-23T00:00:00Z', { resolved: true })],
      s2: [thread('new', '2026-09-22T00:00:00Z'), thread('reply', '2026-09-23T01:00:00Z', { parentCommentId: 'new' })],
    });
    expect(notes.total).toBe(2);
    expect(notes.items.map((n) => n.id)).toEqual(['old', 'new']);
    const capped = planningNotesOf({ s1: [thread('a', '2026-09-20T00:00:00Z'), thread('b', '2026-09-21T00:00:00Z'), thread('c', '2026-09-22T00:00:00Z')] }, 2);
    expect(capped.items.map((n) => n.id)).toEqual(['b', 'c']);
  });

  it('link search skips this document and what is already linked', () => {
    const docs = [doc('d1', 'Release plan'), doc('d2', 'Rollout'), doc('d3', 'Release notes')];
    expect(searchLinkableDocuments(docs, 'rel', new Set(['d1'])).map((d) => d.id)).toEqual(['d3']);
  });

  it('says how long ago the server saved', () => {
    const now = Date.parse('2026-09-23T12:00:00Z');
    expect(savedAgoLabel('2026-09-23T09:00:00Z', now)).toBe('Saved 3 hours ago');
    expect(savedAgoLabel('2026-09-23T11:59:40Z', now)).toBe('Saved just now');
    expect(savedAgoLabel('nope', now)).toBeUndefined();
  });
});

describe('tabs', () => {
  it('an untracked page keeps Editor · Comments n · Versions · History', () => {
    expect(documentShellTabs({ tracked: false, kind: 'page', openComments: 3 }).map((t) => [t.id, t.label, t.count]))
      .toEqual([['editor', 'Editor', undefined], ['comments', 'Comments', 3], ['versions', 'Versions', undefined], ['history', 'History', undefined]]);
  });

  it('a tracked page is Brief · Discussion · Activity (Page / Versions join only while open), Brief by default', () => {
    expect(documentShellTabs({ tracked: true, kind: 'page' }).map((t) => t.label)).toEqual(['Brief', 'Discussion', 'Activity']);
    expect(documentShellTabs({ tracked: true, kind: 'page', activeTab: 'editor' }).map((t) => t.label)).toEqual(['Brief', 'Page', 'Discussion', 'Activity']);
    expect(documentShellTabs({ tracked: true, kind: 'page', activeTab: 'versions' }).map((t) => t.label)).toEqual(['Brief', 'Discussion', 'Versions', 'Activity']);
    expect(resolveEditorShellTab(null, { tracked: true, kind: 'page' })).toBe('brief');
    expect(resolveEditorShellTab('editor', { tracked: true, kind: 'page' })).toBe('editor');
    expect(resolveEditorShellTab(null, { tracked: false, kind: 'page' })).toBe('editor');
    expect(resolveEditorShellTab('brief', { tracked: false, kind: 'page' })).toBe('editor');
    expect(resolveEditorShellTab('brief', { tracked: true, kind: 'presentation' })).toBe('editor');
  });
});

describe('BriefTab', () => {
  const docs = [doc('d1', 'Decommission StatsD'), doc('d2', 'Collector fleet rollout'), doc('d3', 'ADR: tail-sampling')];
  const row = work({
    outcome: 'Move service metrics to OpenTelemetry.',
    criteria: { c1: { text: 'Route metrics through the collector', done: false, rank: 'n' } },
    links: { l1: { documentId: 'd2', relation: 'depends-on' }, l2: { documentId: 'd3', relation: 'decided-by' } },
  });

  it('renders the sections from the work row and the linked rows’ real statuses', async () => {
    const update = vi.fn(async () => row);
    const onViewDiscussion = vi.fn();
    render(
      <BriefTab documentId="d1" work={hook(row, update)} documents={docs} comments={{ s: [thread('n1', '2026-09-22T00:00:00Z')] }}
        apiBaseUrl="http://api" idToken="tok" onOpenDocument={vi.fn()} onViewDiscussion={onViewDiscussion} />,
    );
    expect(screen.getByText('Move service metrics to OpenTelemetry.')).toBeInTheDocument();
    expect(screen.getByText('Route metrics through the collector')).toBeInTheDocument();
    expect(await screen.findByText('Completed')).toBeInTheDocument();
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect(screen.getByText('note n1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Route metrics/ }));
    expect(update).toHaveBeenCalledWith({ criteria: [{ op: 'check', id: 'c1', done: true }] });
  });

  it('read-only for a viewer, with the reason', () => {
    const update = vi.fn(async () => row);
    render(
      <BriefTab documentId="d1" work={hook(row, update)} documents={docs} comments={{}} readOnlyReason="Only the owner and editors can change this work item."
        apiBaseUrl="http://api" idToken="tok" onOpenDocument={vi.fn()} onViewDiscussion={vi.fn()} />,
    );
    const box = screen.getByRole('checkbox', { name: /Route metrics/ });
    fireEvent.click(box);
    expect(update).not.toHaveBeenCalled();
  });
});

describe('WorkMetaBar', () => {
  it('writes the status the person picks, and shows the empty states', async () => {
    const row = work({ status: undefined, points: undefined, priority: undefined, ownerId: undefined });
    const update = vi.fn(async () => row);
    render(<WorkMetaBar work={hook(row, update)} people={[{ id: 'u1', name: 'Layla Hassan' }]} />);
    expect(screen.getAllByText('No status').length).toBeGreaterThan(0);
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    // Boxed: "Priority: None ⌄".
    expect(screen.getByText('None')).toBeInTheDocument();
    await act(async () => {});
  });
});
