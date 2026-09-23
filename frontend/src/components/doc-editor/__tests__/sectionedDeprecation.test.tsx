// The sectioned document format is deprecated (2026-09-22): nothing new is
// created in it, and existing sectioned documents open under a notice that
// hosts Convert to page. These pin the refusal paths and the notice.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as Y from 'yjs';
import SectionedDocumentNotice, { SECTIONED_DEPRECATION_MESSAGE } from '../SectionedDocumentNotice';
import { startAsPage } from '../legacyBodyOffer';
import { effectiveShape } from '../../../hooks/useDocuments';

describe('creating a document never produces the sectioned shape', () => {
  it('defaults an omitted shape to page', () => {
    expect(effectiveShape(undefined)).toBe('page');
  });
  it('coerces an explicit sections request to page', () => {
    expect(effectiveShape('sections')).toBe('page');
  });
  it('leaves page, diagram and presentation alone', () => {
    expect(effectiveShape('page')).toBe('page');
    expect(effectiveShape('diagram')).toBe('diagram');
    expect(effectiveShape('presentation')).toBe('presentation');
  });
});

describe('SectionedDocumentNotice', () => {
  it('shows the deprecation message and hands over a slot for Convert to page', () => {
    const onSlot = vi.fn();
    render(<SectionedDocumentNotice onSlot={onSlot} />);
    expect(screen.getByTestId('sectioned-deprecation-notice')).toHaveTextContent(SECTIONED_DEPRECATION_MESSAGE);
    const slot = screen.getByTestId('sectioned-deprecation-convert-slot');
    expect(onSlot).toHaveBeenCalledWith(slot);
  });

  it('without a slot (a reader) it still warns, and names who can convert', () => {
    render(<SectionedDocumentNotice />);
    expect(screen.getByTestId('sectioned-deprecation-notice')).toHaveTextContent(/deprecated/);
    expect(screen.getByTestId('sectioned-deprecation-notice')).toHaveTextContent(/can edit it can convert/);
    expect(screen.queryByTestId('sectioned-deprecation-convert-slot')).toBeNull();
  });
});

describe('startAsPage — the empty offer after deprecation', () => {
  it('stamps an empty legacy document as a page, schemaVersion last', () => {
    const doc = new Y.Doc();
    expect(startAsPage(doc, { id: 'd1', title: 'Notes', createdBy: 'u1' })).toBe(true);
    const meta = doc.getMap('meta');
    expect(meta.get('schemaVersion')).toBe(2);
    expect(meta.get('templateApplied')).toBe(true);
    expect(meta.get('title')).toBe('Notes');
    expect(doc.getArray('sections').length).toBe(0);
  });

  it('never touches a document that already has a schema version', () => {
    const doc = new Y.Doc();
    doc.getMap('meta').set('schemaVersion', 2);
    doc.getMap('meta').set('title', 'Kept');
    expect(startAsPage(doc, { id: 'd1', title: 'Other', createdBy: 'u1' })).toBe(false);
    expect(doc.getMap('meta').get('title')).toBe('Kept');
  });
});
