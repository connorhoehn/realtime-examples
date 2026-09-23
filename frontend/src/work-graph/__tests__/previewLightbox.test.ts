import { describe, expect, it } from 'vitest';
import { lightboxHandles, lightboxImages } from '../previewLightbox';

const revision = {
  previewHandle: 'deck.v5',
  anchors: [{ kind: 'slide', id: 's1' }, { kind: 'slide', id: 's2' }, { kind: 'section', id: 'x' }, { kind: 'slide', id: 's3' }],
};
const caption = (anchor: string | undefined) => (anchor ? `Sprint review · v5 · ${anchor}` : 'Sprint review · v5');

describe('larger-preview lightbox', () => {
  it('lists every slide of the revision in deck order (not "1 / 1")', () => {
    expect(lightboxHandles(revision).map((page) => page.handle)).toEqual(['deck.v5.s1', 'deck.v5.s2', 'deck.v5.s3']);
    const { images, index, anchorIds } = lightboxImages(revision, 's2', (handle) => `blob:${handle}`, caption);
    expect(images.map((image) => image.src)).toEqual(['blob:deck.v5.s1', 'blob:deck.v5.s2', 'blob:deck.v5.s3']);
    expect(index).toBe(1);
    expect(anchorIds).toEqual(['s1', 's2', 's3']);
    expect(images[2]).toMatchObject({ alt: 'Sprint review · v5 · s3', caption: 'Sprint review · v5 · s3' });
  });

  it('leaves out pages whose preview has not landed, and keeps the open page selected', () => {
    const { images, index } = lightboxImages(revision, 's3', (handle) => (handle === 'deck.v5.s2' ? undefined : `blob:${handle}`), caption);
    expect(images.map((image) => image.src)).toEqual(['blob:deck.v5.s1', 'blob:deck.v5.s3']);
    expect(index).toBe(1);
  });

  it('falls back to the cover when no page resolved, and is empty with no bytes at all', () => {
    const cover = lightboxImages(revision, 's1', (handle) => (handle === 'deck.v5' ? 'blob:cover' : undefined), caption);
    expect(cover.images).toEqual([{ src: 'blob:cover', alt: 'Sprint review · v5 · s1', caption: 'Sprint review · v5 · s1' }]);
    expect(lightboxImages(revision, undefined, () => undefined, caption).images).toEqual([]);
    expect(lightboxImages(undefined, undefined, () => 'x', caption).images).toEqual([]);
  });

  it('a revision without pages is its cover alone', () => {
    expect(lightboxHandles({ previewHandle: 'doc.v2' })).toEqual([{ handle: 'doc.v2' }]);
  });
});
