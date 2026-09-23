// The folded column's icons for the workbench's parts: task only while there
// is one, comments and details always; a badge where something needs someone;
// and which tab each opens to.
import { describe, expect, it } from 'vitest';
import { workbenchEntries, workbenchTabForEntry } from '../workbenchEntries';
import type { StoredDocumentTask } from '../../editorShellBinding';

const task = (status: StoredDocumentTask['status']): StoredDocumentTask => ({ title: 'Tighten slide 2', status, canStop: false });

describe('workbenchEntries', () => {
  it('shows comments and details with no task, badging open comments only', () => {
    const entries = workbenchEntries({ kind: 'page', openComments: 3 });
    expect(entries.map((e) => e.id)).toEqual(['details', 'comments']);
    expect(entries[1]!.badge).toBe(3);
    expect(entries[0]!.badge).toBeUndefined();
    expect(workbenchEntries({ kind: 'page', openComments: 0 })[1]!.badge).toBeUndefined();
  });

  it('adds the task first while one exists, badged while it is live or failed, not once it is done', () => {
    expect(workbenchEntries({ kind: 'presentation', task: task('running') }).map((e) => [e.id, e.badge])).toEqual([
      ['task', 1], ['details', undefined], ['comments', undefined],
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
