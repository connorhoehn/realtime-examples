import { describe, expect, it } from 'vitest';
import { deckHeadingSubtitle } from '../presentationDocument';

describe('deckHeadingSubtitle', () => {
  it('names the deck heading only where it differs from the document name', () => {
    expect(deckHeadingSubtitle('audit-e2e-1790150600', 'Audit E2E')).toBe('Titled “Audit E2E”');
    expect(deckHeadingSubtitle('audit-e2e', 'Audit E2E')).toBeUndefined();
    expect(deckHeadingSubtitle('Q4 review', '  ')).toBeUndefined();
    expect(deckHeadingSubtitle(undefined, undefined)).toBeUndefined();
  });
});
