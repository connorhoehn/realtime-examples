/**
 * Reading a `/deck --preview` card.
 *
 * The card came back over the wire, so the thing worth asserting is what
 * happens to a malformed one: no Save button rather than a Save that posts
 * something the server refuses. And that the note says the two facts the card
 * exists to say — nothing was stored, and whether a model wrote the slides.
 */
import { describe, it, expect } from 'vitest';
import { deckPreviewFromMetadata, deckPreviewNote, svgDataUri } from '../deckPreviewCard';

const SPEC = { title: 'Sprint review', slides: [{ id: 's1', layout: 'title', title: 'Sprint review', sources: [] }] };

function card(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'agent-run',
    cardKind: 'deck-preview',
    persisted: false,
    slideCount: 7,
    specSource: 'model',
    warnings: ['Every slide cites the same source'],
    thumbnail: { slideId: 's1', title: 'Sprint review', svg: '<svg/>' },
    spec: SPEC,
    ...overrides,
  };
}

describe('deckPreviewFromMetadata', () => {
  it('reads the deck a preview drew', () => {
    expect(deckPreviewFromMetadata(card())).toEqual({
      title: 'Sprint review',
      slideCount: 7,
      spec: SPEC,
      specSource: 'model',
      warnings: ['Every slide cites the same source'],
      thumbnailSvg: '<svg/>',
      thumbnailTitle: 'Sprint review',
    });
  });

  it('is null for anything that is not a deck preview', () => {
    expect(deckPreviewFromMetadata(undefined)).toBeNull();
    expect(deckPreviewFromMetadata({ kind: 'agent-run', runId: 'r-1' })).toBeNull();
  });

  it('is null when the spec is missing or has no slides — there would be nothing to save', () => {
    expect(deckPreviewFromMetadata(card({ spec: undefined }))).toBeNull();
    expect(deckPreviewFromMetadata(card({ spec: { title: 'x', slides: [] } }))).toBeNull();
  });

  it('treats an unrecognised source as the fallback, never as the model', () => {
    expect(deckPreviewFromMetadata(card({ specSource: 'something-else' }))!.specSource).toBe('fixture');
  });

  it('drops a thumbnail that is not markup, rather than offering an empty viewer', () => {
    expect(deckPreviewFromMetadata(card({ thumbnail: { slideId: 's1' } }))).not.toHaveProperty('thumbnailSvg');
  });
});

describe('deckPreviewNote', () => {
  it('says nothing was saved, that the model wrote it, and repeats the warnings verbatim', () => {
    const note = deckPreviewNote(deckPreviewFromMetadata(card())!);
    expect(note).toContain('Preview only — nothing has been saved. 7 slides.');
    expect(note).toContain('Drafted by the model.');
    expect(note).toContain('Every slide cites the same source');
  });

  it('carries the reason the model did not write it', () => {
    const note = deckPreviewNote(deckPreviewFromMetadata(card({ specSource: 'fixture', specSourceReason: 'claude is not authenticated' }))!);
    expect(note).toContain("Assembled from the source's own structure");
    expect(note).toContain('claude is not authenticated');
  });
});

describe('svgDataUri', () => {
  it('base64-encodes, so a slide full of #hex colours survives', () => {
    const uri = svgDataUri('<svg fill="#0F1117"/>');
    expect(uri.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(atob(uri.slice('data:image/svg+xml;base64,'.length))).toBe('<svg fill="#0F1117"/>');
  });
});
