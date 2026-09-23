import { describe, expect, it, vi } from 'vitest';
import {
  createWorkbenchStore,
  documentBreadcrumbs,
  fileKindFor,
  fileKindOf,
  parseEditorShellTab,
} from '../../editorShellBinding';
import { taskFromDeckRevise } from '../DocumentWorkbench';
import { documentTreeNodes } from '../DocumentExplorer';
import type { DocumentInfo } from '../../DocumentListPage';

const doc = (over: Partial<DocumentInfo>): DocumentInfo => ({
  id: 'd', title: 'Doc', type: '', status: 'draft', createdBy: 'u', createdAt: '2026-09-01T00:00:00Z',
  updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), icon: '', ...over,
});

describe('workbench store — open comments', () => {
  it('stores a count per file, skips a same-value report, and clears on null', () => {
    const store = createWorkbenchStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.reportOpenComments('d1', 2);
    expect(store.get().openComments).toEqual({ d1: 2 });
    store.reportOpenComments('d1', 2);
    expect(listener).toHaveBeenCalledTimes(1);
    store.reportOpenComments('d1', 0);
    expect(store.get().openComments.d1).toBe(0);
    store.reportOpenComments('d1', null);
    expect(store.get().openComments).toEqual({});
    store.reportOpenComments('d1', null);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('editorShellBinding', () => {
  it('reads the shell tab from the URL, defaulting to editor', () => {
    expect(parseEditorShellTab('versions')).toBe('versions');
    expect(parseEditorShellTab('nope')).toBe('editor');
    expect(parseEditorShellTab(null)).toBe('editor');
  });

  it('treats only presentation as a deck', () => {
    expect(fileKindOf('presentation')).toBe('presentation');
    expect(fileKindOf('Bug Report')).toBe('page');
    expect(fileKindOf('Diagram')).toBe('diagram');
    expect(fileKindOf(undefined)).toBe('page');
  });

  it('a reported kind wins over the list type, for the shell mark and the explorer row', () => {
    const store = createWorkbenchStore();
    store.reportFileKind('d', { kind: 'diagram', label: 'Excalidraw diagram' });
    const kinds = store.get().kinds;
    expect(fileKindFor('d', '', kinds)).toBe('diagram');
    expect(fileKindFor('other', '', kinds)).toBe('page');
    expect(fileKindFor(undefined, 'presentation', kinds)).toBe('presentation');
    // Only a changed report replaces the map, so kind subscribers do not re-render on repeats.
    store.reportFileKind('d', { kind: 'diagram', label: 'Excalidraw diagram' });
    expect(store.get().kinds).toBe(kinds);
    const row = documentTreeNodes([doc({ id: 'd' })], {}, {}, undefined, {}, {}, kinds).find((n) => n.id === 'd')!;
    expect((row.icon as { props: { kind: string } }).props.kind).toBe('diagram');
  });

  it('builds crumbs through the folder and ancestors, stopping on a cycle', () => {
    const docs = [
      doc({ id: 'a', title: 'Plan', type: 'Spec' }),
      doc({ id: 'b', title: 'Risks', type: 'Spec', parentId: 'a' }),
      doc({ id: 'c', title: 'Notes', type: 'Spec', parentId: 'b' }),
    ];
    const link = (path: string) => ({ label: '', href: path });
    expect(documentBreadcrumbs(docs, 'c', link).map((c) => c.label)).toEqual(['All documents', 'Spec', 'Plan', 'Risks']);
    const cyclic = [doc({ id: 'x', title: 'X', parentId: 'y' }), doc({ id: 'y', title: 'Y', parentId: 'x' })];
    expect(documentBreadcrumbs(cyclic, 'x', link).map((c) => c.label)).toEqual(['All documents', 'Untyped', 'Y']);
  });

  it('skips a same-content report and always stops through the newest handler', () => {
    const store = createWorkbenchStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const first = vi.fn();
    const second = vi.fn();
    store.reportTask('d1', { title: 'Revise', status: 'running', onStop: first });
    store.reportTask('d1', { title: 'Revise', status: 'running', onStop: second });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().tasks['d1']).toMatchObject({ title: 'Revise', canStop: true });
    store.stop('d1');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    store.reportTask('d1', null);
    expect(store.get().tasks['d1']).toBeUndefined();
  });
});

describe('taskFromDeckRevise', () => {
  const base = {
    requestId: 'r', documentId: 'd', userId: 'u', scope: 'slide' as const, slideId: 's2',
    phase: 'asking-model' as const, label: 'Writing the edit', startedAt: 1_000, updatedAt: 2_000,
  };
  it('shows phase only, never a percentage', () => {
    const task = taskFromDeckRevise(base, 3_000)!;
    expect(task).toMatchObject({ title: 'Revise a slide', status: 'running', phase: 'Writing the edit', canStop: false });
    expect(task.percent).toBeUndefined();
  });
  it('names the targeted part and the failure reason', () => {
    expect(taskFromDeckRevise({ ...base, target: { field: 'bullets', index: 2 } }, 3_000)!.title).toBe('Revise the bullets of a slide');
    expect(taskFromDeckRevise({ ...base, phase: 'failed', reason: 'The model did not answer.' }, 3_000))
      .toMatchObject({ status: 'failed', description: 'The model did not answer.' });
  });
  it('drops a settled revise after five minutes', () => {
    expect(taskFromDeckRevise({ ...base, phase: 'completed' }, 2_000 + 6 * 60_000)).toBeNull();
  });
});

describe('documentTreeNodes row meta', () => {
  it('puts the deck version, else the update time, in hoverMeta, and a kind mark on every row', () => {
    const nodes = documentTreeNodes(
      [doc({ id: 'deck', type: 'presentation' }), doc({ id: 'page', type: 'Spec' })],
      {}, {}, undefined, {}, { deck: 'v4' },
    );
    expect(nodes.find((n) => n.id === 'deck')?.hoverMeta).toBe('v4');
    expect(nodes.find((n) => n.id === 'page')?.hoverMeta).toBe('3h ago');
    expect(nodes.every((n) => n.icon)).toBe(true);
  });
});
