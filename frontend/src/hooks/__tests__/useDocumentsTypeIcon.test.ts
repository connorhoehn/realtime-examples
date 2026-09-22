import { describe, expect, it } from 'vitest';
import { withTypeIcon, type DocumentInfo } from '../useDocuments';
import { PRESENTATION_ICON } from '../../components/doc-editor/useCreatePresentation';

const row = (over: Partial<DocumentInfo>): DocumentInfo => ({
  id: 'd1', title: 'Sprint review', type: 'presentation', status: 'draft',
  createdBy: 'dev-connor', createdAt: '2026-09-22T00:00:00Z', updatedAt: '2026-09-22T00:00:00Z', icon: '',
  ...over,
});

describe('withTypeIcon', () => {
  it('gives a presentation that arrived without an icon the deck icon', () => {
    expect(withTypeIcon(row({})).icon).toBe(PRESENTATION_ICON);
  });

  it('keeps an icon the row already carries', () => {
    expect(withTypeIcon(row({ icon: '🎯' })).icon).toBe('🎯');
  });

  it('leaves other types alone rather than inventing an icon', () => {
    const doc = row({ type: 'custom' });
    expect(withTypeIcon(doc)).toBe(doc);
  });
});
