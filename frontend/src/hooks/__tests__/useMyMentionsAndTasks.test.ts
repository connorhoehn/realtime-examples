// My Items has to work on the document shape people actually use.
//
// It used to walk `sections` and look up `comments[section.id]`. A CANVAS
// document has no sections — its comments are anchored to text ranges and
// filed under an empty section id — so the loop looked at nothing and the
// panel was permanently empty on every page-shaped document. It read as
// broken, and it was.

import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useMyMentionsAndTasks } from '../useMyMentionsAndTasks';
import type { CommentThread, Section } from '../../types/document';

const comment = (over: Partial<CommentThread> = {}): CommentThread => ({
  id: 'c1',
  userId: 'other',
  displayName: 'Ana Ruiz',
  color: '#000',
  text: '@Eve Thompson could you look at this?',
  timestamp: '2026-09-06T10:00:00.000Z',
  replies: [],
  resolved: false,
  ...(over as CommentThread),
});

const run = (comments: Record<string, CommentThread[]>, sections: Section[] = []) =>
  renderHook(() =>
    useMyMentionsAndTasks({ sections, comments, displayName: 'Eve Thompson', userId: 'u-eve' }),
  ).result.current;

describe('useMyMentionsAndTasks', () => {
  // The regression. Canvas comments arrive under '' because that is what the
  // canvas passes as its section id.
  it('finds a mention on a canvas document, which has no sections', () => {
    const items = run({ '': [comment()] });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('mention');
  });

  it('still finds one on a section document', () => {
    const sections = [{ id: 's1', title: 'Overview', items: [] } as unknown as Section];
    const items = run({ s1: [comment()] }, sections);
    expect(items).toHaveLength(1);
    expect((items[0] as { sectionTitle: string }).sectionTitle).toBe('Overview');
  });

  it('leaves the section title empty rather than skipping a comment with no section', () => {
    const items = run({ '': [comment()] });
    expect((items[0] as { sectionTitle: string }).sectionTitle).toBe('');
  });

  it('ignores a comment that mentions somebody else', () => {
    expect(run({ '': [comment({ text: '@Ana Ruiz can you check?' } as Partial<CommentThread>)] }))
      .toHaveLength(0);
  });

  // You are not notified about your own remarks.
  it('ignores your own comment even when it mentions you', () => {
    expect(run({ '': [comment({ userId: 'u-eve' } as Partial<CommentThread>)] })).toHaveLength(0);
  });

  it('reads a mention in any case', () => {
    expect(run({ '': [comment({ text: 'hey @eve thompson look' } as Partial<CommentThread>)] }))
      .toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Tasks: the label is not the person
// ---------------------------------------------------------------------------

const task = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  text: 'Confirm the launch date',
  status: 'pending',
  assignee: '',
  ackedBy: '',
  ackedAt: '',
  priority: 'medium',
  notes: '',
  ...over,
});

const withTasks = (items: Record<string, unknown>[]) =>
  run({}, [{ id: 's1', title: 'Overview', items } as unknown as Section]);

describe('useMyMentionsAndTasks — whose task is it', () => {
  it('claims an item by its assigneeId, not by what the assignee is called', () => {
    const items = withTasks([task({ assignee: 'Eve Thompson', assigneeId: 'u-eve' })]);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('task');
  });

  // Two people can share a display name. Once a row carries an identity, the
  // identity is the answer — a matching label on somebody else's item is not.
  it('does not claim an item whose assigneeId is somebody else, even under my name', () => {
    expect(withTasks([task({ assignee: 'Eve Thompson', assigneeId: 'u-other' })])).toHaveLength(0);
  });

  it('still claims a pre-split row that only has my display name', () => {
    expect(withTasks([task({ assignee: 'Eve Thompson' })])).toHaveLength(1);
  });

  it('still claims a pre-split row whose assignee field holds my userId', () => {
    expect(withTasks([task({ assignee: 'u-eve' })])).toHaveLength(1);
  });

  it('ignores an unassigned item', () => {
    expect(withTasks([task()])).toHaveLength(0);
  });
});
