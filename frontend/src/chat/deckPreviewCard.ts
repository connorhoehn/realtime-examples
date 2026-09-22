// frontend/src/chat/deckPreviewCard.ts
//
// Reading a `/deck --preview` card, and turning it into a real presentation.
//
// The preview run stores NOTHING — no document, no revision, no blob. What
// comes back is the spec the generator drafted plus one rendered slide, held
// privately for the person who asked. Saving it is a separate, deliberate act:
// create the row, then `POST /api/documents/:id/revisions` with the same spec,
// which is the only call in the deck path that writes.
//
// Card metadata is untrusted in the ordinary way — it came back over the wire
// — so nothing is read out of it without being checked into a shape the rest
// of the app can act on. A malformed card produces `null` and no Save button
// rather than a button that posts something the server will refuse.

import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';

export interface DeckPreviewCard {
  title: string;
  slideCount: number;
  spec: DeckSpec;
  /** Whether the model wrote the spec, or it was assembled from structure. */
  specSource: 'model' | 'fixture';
  specSourceReason?: string;
  warnings: string[];
  /** The first slide, as the generator drew it. */
  thumbnailSvg?: string;
  thumbnailTitle?: string;
}

function strings(value: unknown, cap: number): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && !!item).slice(0, cap)
    : [];
}

/** The deck preview inside a private run card, or null for anything else. */
export function deckPreviewFromMetadata(metadata: Record<string, unknown> | undefined): DeckPreviewCard | null {
  if (!metadata || metadata.cardKind !== 'deck-preview') return null;
  const spec = metadata.spec as DeckSpec | undefined;
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.slides) || spec.slides.length === 0) return null;
  const thumbnail = metadata.thumbnail as { svg?: unknown; title?: unknown } | undefined;
  const source = metadata.specSource === 'model' ? 'model' : 'fixture';
  return {
    title: typeof spec.title === 'string' && spec.title ? spec.title : 'Presentation',
    slideCount: typeof metadata.slideCount === 'number' ? metadata.slideCount : spec.slides.length,
    spec,
    specSource: source,
    ...(typeof metadata.specSourceReason === 'string' && metadata.specSourceReason
      ? { specSourceReason: metadata.specSourceReason }
      : {}),
    warnings: strings(metadata.warnings, 6),
    ...(thumbnail && typeof thumbnail.svg === 'string' && thumbnail.svg ? { thumbnailSvg: thumbnail.svg } : {}),
    ...(thumbnail && typeof thumbnail.title === 'string' && thumbnail.title ? { thumbnailTitle: thumbnail.title } : {}),
  };
}

/**
 * The sentence under the card.
 *
 * It says the two things this card is for: nothing has been stored, and
 * whether a model wrote these slides. The warnings come along verbatim — they
 * are the generator's own observations about the deck ("Every slide cites the
 * same source"), and paraphrasing them would soften a real finding.
 */
export function deckPreviewNote(deck: DeckPreviewCard): string {
  const parts = [
    `Preview only — nothing has been saved. ${deck.slideCount} slide${deck.slideCount === 1 ? '' : 's'}.`,
    deck.specSource === 'model'
      ? 'Drafted by the model.'
      : `Assembled from the source's own structure, not written by the model${deck.specSourceReason ? `: ${deck.specSourceReason}` : ''}.`,
    ...deck.warnings,
  ];
  return parts.join(' ');
}

/**
 * An SVG as an image source.
 *
 * Base64 rather than percent-encoding: a slide's markup carries `#` in every
 * colour, and a raw `data:image/svg+xml,` URI truncates at the first one.
 */
export function svgDataUri(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}
