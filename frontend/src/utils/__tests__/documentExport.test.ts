// frontend/src/utils/__tests__/documentExport.test.ts
//
// Tests for exportToMarkdown and exportToPlainText: task checkbox rendering,
// plain-text status labels, section structure, nested comment indentation.

import { describe, it, expect } from 'vitest';
import type { DocumentData, Section, TaskItem, CommentThread } from '../../types/document';
import { exportToMarkdown, exportToPlainText } from '../documentExport';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function task(overrides: Partial<TaskItem>): TaskItem {
  return {
    id: 't1',
    text: 'Do something',
    status: 'pending',
    assignee: '',
    ackedBy: '',
    ackedAt: '',
    priority: 'medium',
    notes: '',
    ...overrides,
  };
}

function section(overrides: Partial<Section> & { contentMarkdown?: string; comments?: CommentThread[] } = {}): Section {
  const { contentMarkdown, comments, ...rest } = overrides;
  const base: Section = {
    id: 's1',
    type: 'tasks',
    title: 'My Section',
    collapsed: false,
    items: [],
    ...rest,
  };
  if (contentMarkdown !== undefined) (base as Record<string, unknown>)['contentMarkdown'] = contentMarkdown;
  if (comments !== undefined) (base as Record<string, unknown>)['comments'] = comments;
  return base;
}

function doc(...sections: Section[]): DocumentData {
  return {
    meta: { title: 'Test Document' } as DocumentData['meta'],
    sections,
  };
}

function thread(overrides: Partial<CommentThread> & { replies?: CommentThread[] } = {}): CommentThread {
  return {
    id: 'c1',
    text: 'A comment',
    userId: 'u1',
    displayName: 'Alice',
    color: '#ff0000',
    timestamp: '2026-05-06T00:00:00.000Z',
    parentCommentId: null,
    replies: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// exportToMarkdown — document title
// ---------------------------------------------------------------------------

describe('exportToMarkdown — document title', () => {
  it('starts with an H1 of the document title', () => {
    const output = exportToMarkdown(doc());
    expect(output).toMatch(/^# Test Document\n/);
  });

  it('ends with a newline', () => {
    expect(exportToMarkdown(doc())).toMatch(/\n$/);
  });
});

// ---------------------------------------------------------------------------
// exportToMarkdown — section headers
// ---------------------------------------------------------------------------

describe('exportToMarkdown — section headers', () => {
  it('renders section title as H2', () => {
    const output = exportToMarkdown(doc(section({ title: 'Goals' })));
    expect(output).toContain('## Goals');
  });

  it('renders multiple sections in order', () => {
    const output = exportToMarkdown(doc(
      section({ title: 'First' }),
      section({ id: 's2', title: 'Second' }),
    ));
    const firstIdx = output.indexOf('## First');
    const secondIdx = output.indexOf('## Second');
    expect(firstIdx).toBeLessThan(secondIdx);
  });
});

// ---------------------------------------------------------------------------
// exportToMarkdown — task checkboxes
// ---------------------------------------------------------------------------

describe('exportToMarkdown — task checkboxes', () => {
  it('renders pending task with unchecked box', () => {
    const output = exportToMarkdown(doc(section({ items: [task({ status: 'pending', text: 'Buy milk' })] })));
    expect(output).toContain('- [ ] Buy milk');
  });

  it('renders done task with checked box', () => {
    const output = exportToMarkdown(doc(section({ items: [task({ status: 'done', text: 'Deploy' })] })));
    expect(output).toContain('- [x] Deploy');
  });

  it('renders acked task with checked box', () => {
    const output = exportToMarkdown(doc(section({ items: [task({ status: 'acked', text: 'Reviewed' })] })));
    expect(output).toContain('- [x] Reviewed');
  });

  it('renders rejected task with unchecked box', () => {
    const output = exportToMarkdown(doc(section({ items: [task({ status: 'rejected', text: 'Skip this' })] })));
    expect(output).toContain('- [ ] Skip this');
  });
});

// ---------------------------------------------------------------------------
// exportToMarkdown — section body content
// ---------------------------------------------------------------------------

describe('exportToMarkdown — section content', () => {
  it('includes contentMarkdown when present', () => {
    const output = exportToMarkdown(doc(section({ contentMarkdown: 'Some **rich** text' })));
    expect(output).toContain('Some **rich** text');
  });

  it('does not throw when no items or content', () => {
    expect(() => exportToMarkdown(doc(section()))).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// exportToMarkdown — comments
// ---------------------------------------------------------------------------

describe('exportToMarkdown — comments', () => {
  it('renders comments section heading with count', () => {
    const t = thread({ text: 'Looks good', displayName: 'Bob' });
    const output = exportToMarkdown(doc(section({ comments: [t] })));
    expect(output).toContain('### Comments (1)');
  });

  it('renders comment text with author name', () => {
    const t = thread({ displayName: 'Alice', text: 'LGTM' });
    const output = exportToMarkdown(doc(section({ comments: [t] })));
    expect(output).toContain('> **Alice**: LGTM');
  });

  it('indents nested replies', () => {
    const reply = thread({ id: 'c2', displayName: 'Bob', text: 'Thanks', replies: [] });
    const parent = thread({ displayName: 'Alice', text: 'LGTM', replies: [reply] });
    const output = exportToMarkdown(doc(section({ comments: [parent] })));
    expect(output).toContain('>');
    // Reply should be indented (2 spaces per level)
    expect(output).toContain('  > **Bob**: Thanks');
  });

  it('does not render comments section when no comments', () => {
    const output = exportToMarkdown(doc(section({ comments: [] })));
    expect(output).not.toContain('### Comments');
  });
});

// ---------------------------------------------------------------------------
// exportToPlainText — document title
// ---------------------------------------------------------------------------

describe('exportToPlainText — document title', () => {
  it('starts with the plain document title (no # prefix)', () => {
    const output = exportToPlainText(doc());
    expect(output).toMatch(/^Test Document\n/);
    expect(output).not.toContain('#');
  });

  it('ends with a newline', () => {
    expect(exportToPlainText(doc())).toMatch(/\n$/);
  });
});

// ---------------------------------------------------------------------------
// exportToPlainText — task status labels
// ---------------------------------------------------------------------------

describe('exportToPlainText — task status labels', () => {
  it.each([
    ['pending', 'PENDING'],
    ['acked', 'ACKED'],
    ['done', 'DONE'],
    ['rejected', 'REJECTED'],
  ] as [TaskItem['status'], string][])(
    'renders %s as [%s]',
    (status, label) => {
      const output = exportToPlainText(doc(section({ items: [task({ status, text: 'item' })] })));
      expect(output).toContain(`[${label}] item`);
    },
  );
});

// ---------------------------------------------------------------------------
// exportToPlainText — no markdown syntax
// ---------------------------------------------------------------------------

describe('exportToPlainText — no markdown syntax', () => {
  it('does not include ## section headers', () => {
    const output = exportToPlainText(doc(section({ title: 'Goals' })));
    expect(output).not.toContain('##');
    expect(output).toContain('Goals');
  });

  it('does not include checkbox markdown syntax', () => {
    const output = exportToPlainText(doc(section({ items: [task({ status: 'done' })] })));
    expect(output).not.toContain('- [');
  });
});
