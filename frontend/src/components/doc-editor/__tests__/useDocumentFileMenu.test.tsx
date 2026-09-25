// The head's ⋯ file menu: access decides which rows are disabled and why;
// Save as template reads the page's section headings.
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { headingsOf, useDocumentFileMenu, CREATE_FROM_PIPELINES } from '../useDocumentFileMenu';

vi.mock('@connorhoehn/realtime-modules/client', () => ({ usePipelineCatalog: () => ({ summaries: [], loading: false }), putRunDraft: vi.fn() }));

describe('headingsOf', () => {
  it('lists ## and ### headings once, in order, not the title', () => {
    expect(headingsOf('# Title\n\n## Agenda\ntext\n### Risks\n## Agenda\n')).toEqual(['Agenda', 'Risks']);
  });
});

describe('useDocumentFileMenu', () => {
  const base = { documentId: 'd1', title: 'Plan', kind: 'page' as const, idToken: 't', onExport: vi.fn(), onRename: vi.fn(), getMarkdown: () => '' };

  it('greys the edits for a reader, with the reason, and keeps the reads', () => {
    const { result } = renderHook(() => useDocumentFileMenu({ ...base, canEdit: false, readOnlyReason: 'Approved: read only.' }));
    const a = result.current.fileActions;
    expect(a.rename?.disabledReason).toBe('Approved: read only.');
    expect(a.move?.disabledReason).toBe('Approved: read only.');
    expect(a.trash?.disabledReason).toBe('Approved: read only.');
    expect(a.copyLink?.disabledReason).toBeUndefined();
    expect(a.createFrom?.summary?.disabledReason).toBeUndefined();
    expect(a.downloads?.map((d) => d.id)).toEqual(['markdown', 'pdf', 'json']);
  });

  it('asks a signed-out viewer to sign in before starting a run', () => {
    const { result } = renderHook(() => useDocumentFileMenu({ ...base, idToken: null, canEdit: true, readOnlyReason: '' }));
    expect(result.current.fileActions.createFrom?.presentation?.disabledReason).toBe('Sign in to start a run.');
  });

  it('starts the real pipelines', () => {
    expect(CREATE_FROM_PIPELINES).toEqual({ presentation: 'presentation-deck', summary: 'document-summary', actionList: 'document-action-list' });
  });
});
