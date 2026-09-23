// The folded column's icons for the workbench's parts: task only while there
// is one, comments except on a page (its own tab has them; details opens from the head's (i)); a badge where something needs someone;
// and which tab each opens to.
import { describe, expect, it } from 'vitest';
import { workbenchEntries, workbenchTabForEntry } from '../workbenchEntries';
import type { StoredDocumentTask } from '../../editorShellBinding';

const task = (status: StoredDocumentTask['status']): StoredDocumentTask => ({ title: 'Tighten slide 2', status, canStop: false });

describe('workbenchEntries', () => {
  it('shows comments (no details icon) with no task, badging open comments only', () => {
    const entries = workbenchEntries({ kind: 'diagram', openComments: 3 });
    expect(entries.map((e) => e.id)).toEqual(['comments']);
    expect(entries[0]!.badge).toBe(3);
    expect(workbenchEntries({ kind: 'diagram', openComments: 0 })[0]!.badge).toBeUndefined();
  });

  it('puts no comments icon on the strip for a page — its Comments tab carries the count (WS-H)', () => {
    expect(workbenchEntries({ kind: 'page', openComments: 3 })).toEqual([]);
    expect(workbenchEntries({ kind: 'page', task: task('running') }).map((e) => e.id)).toEqual(['task']);
  });

  it('adds the task first while one exists, badged while it is live or failed, not once it is done', () => {
    expect(workbenchEntries({ kind: 'presentation', task: task('running') }).map((e) => [e.id, e.badge])).toEqual([
      ['task', 1], ['comments', undefined],
    ]);
    expect(workbenchEntries({ kind: 'presentation', task: task('failed') })[0]!.badge).toBe(1);
    expect(workbenchEntries({ kind: 'presentation', task: task('failed') })[0]!.label).toContain('failed');
    expect(workbenchEntries({ kind: 'presentation', task: task('done') })[0]!.badge).toBeUndefined();
    expect(workbenchEntries({ kind: 'presentation', task: task('awaiting') })[0]!.badge).toBe(1);
  });

  it('opens the workbench on the part that was pressed; the task reads under Activity', () => {
    expect(workbenchTabForEntry('comments')).toBe('comments');
    expect(workbenchTabForEntry('details')).toBe('details');
    expect(workbenchTabForEntry('task')).toBe('activity');
    expect(workbenchTabForEntry('unknown')).toBe('details');
  });
});
