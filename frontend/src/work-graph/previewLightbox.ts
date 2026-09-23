// "Open larger preview" shows EVERY page of the revision the pane has open,
// not just the one slide — the lightbox's pager walks the deck. The bytes are
// the ones the pane already fetched through the batch preview route
// (`useArtifactPreviews`, one authorization pass per batch); nothing here
// fetches. A page whose preview has not landed yet is left out rather than
// shown blank, and fills in on the next render.

export interface LightboxRevision {
  previewHandle?: string | null;
  anchors?: ReadonlyArray<{ kind: string; id: string }>;
}

export interface LightboxImage { src: string; alt: string; caption?: string }

/** The per-page handles of a revision, in deck order (the cover when it has none). */
export function lightboxHandles(revision: LightboxRevision | undefined | null): Array<{ handle: string; anchorId?: string }> {
  if (!revision?.previewHandle) return [];
  const pages = (revision.anchors ?? []).filter((anchor) => anchor.kind === 'slide' || anchor.kind === 'page');
  if (!pages.length) return [{ handle: revision.previewHandle }];
  return pages.map((anchor) => ({ handle: `${revision.previewHandle}.${anchor.id}`, anchorId: anchor.id }));
}

/**
 * The images for the lightbox and the index to open on (the page the reader
 * had open, else the first). Falls back to the cover alone when no page has
 * resolved — the old behaviour, never an empty viewer.
 */
export function lightboxImages(
  revision: LightboxRevision | undefined,
  anchorId: string | undefined,
  url: (handle: string | undefined) => string | undefined,
  caption: (anchorId: string | undefined) => string | null | undefined,
): { images: LightboxImage[]; index: number; anchorIds: Array<string | undefined> } {
  const images: LightboxImage[] = [];
  const anchorIds: Array<string | undefined> = [];
  let index = 0;
  for (const page of lightboxHandles(revision)) {
    const src = url(page.handle);
    if (!src) continue;
    if (page.anchorId && page.anchorId === anchorId) index = images.length;
    const text = caption(page.anchorId);
    images.push({ src, alt: text ?? 'Revision preview', ...(text ? { caption: text } : {}) });
    anchorIds.push(page.anchorId);
  }
  if (!images.length && revision?.previewHandle) {
    const src = url(revision.previewHandle);
    const text = caption(anchorId);
    if (src) {
      images.push({ src, alt: text ?? 'Revision preview', ...(text ? { caption: text } : {}) });
      anchorIds.push(anchorId);
    }
  }
  return { images, index, anchorIds };
}
