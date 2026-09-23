// frontend/src/components/doc-editor/presentationDocument.ts
//
// Reading a generated deck: its revisions, and one revision's slide previews.
//
// Both platform routes answer `private, no-store` behind a bearer —
// `/revisions` lists what exists, `/revisions/:rev/slides/:id.svg` serves one
// preview inert (its own CSP, `nosniff`, no framing) — so neither has an
// address a browser could request on its own. Each is fetched with the same
// bearer as every other platform call and held as an object URL for exactly as
// long as it is on screen, the same treatment `work-graph/previews.tsx` gives
// revision previews.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../../utils/platformApi';

/** One revision, as `GET /api/documents/:id/revisions` shapes it. */
export interface PresentationRevisionView {
  id: string;
  label: string;
  createdAt: string;
  createdBy: string;
  slideCount: number;
  contentType?: string;
  sizeBytes?: number;
  /**
   * Whether the DeckSpec this revision was rendered from was kept. False for
   * revisions written before specs were stored: they can be read and
   * downloaded, but not reopened for editing.
   */
  hasSpec?: boolean;
  /** What the revision cited, as the generator recorded it. */
  sources?: Array<{ documentId: string; title: string; kind?: 'document' | 'transcript' }>;
  /** A composer edit's revision names the run that wrote it (platform `producedBy`). */
  producedBy?: { pipelineId: string; runId: string; requestId: string };
  /** The deck's own title (its spec's), sent only where it differs from the document's. */
  heading?: string;
  slides: Array<{ id: string; index: number; title: string; previewHandle?: string }>;
}

/**
 * "Titled “Audit E2E”" — the deck's own heading as a subtitle, when it says
 * something the document's name does not. Never a second name: case, spacing
 * and dashes are not a difference ("audit-e2e" is "Audit E2E").
 */
export function deckHeadingSubtitle(documentTitle: string | undefined, heading: string | undefined): string | undefined {
  const text = heading?.trim();
  if (!text) return undefined;
  const fold = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return fold(text) === fold(documentTitle ?? '') ? undefined : `Titled “${text.slice(0, 120)}”`;
}

export interface PresentationDocumentResponse {
  documentId: string;
  title: string;
  type: string;
  revisions: PresentationRevisionView[];
}

/** How many slide previews are held at once. A deck, not an image cache. */
export const MAX_SLIDE_PREVIEWS = 40;

export interface UsePresentationOptions {
  documentId: string;
  idToken: string | null;
}

export interface PresentationState {
  title: string;
  revisions: PresentationRevisionView[];
  state: 'loading' | 'ready' | 'empty' | 'error';
  error: string | null;
  reload: () => void;
}

export function usePresentationDocument({ documentId, idToken }: UsePresentationOptions): PresentationState {
  const [data, setData] = useState<PresentationDocumentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);

  useEffect(() => {
    if (!idToken) return undefined;
    const controller = new AbortController();
    let live = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions`,
          { headers: { authorization: `Bearer ${idToken}` }, signal: controller.signal },
        );
        if (!res.ok) throw new Error(`the revisions answered ${res.status}`);
        const body = await res.json() as PresentationDocumentResponse;
        if (!live) return;
        setData(body);
        setError(null);
      } catch (err) {
        if (!live || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'The presentation could not be read');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [documentId, idToken, generation]);

  const revisions = data?.revisions ?? [];
  return {
    title: data?.title ?? 'Presentation',
    revisions,
    state: loading && !data ? 'loading'
      : error && !data ? 'error'
        : revisions.length === 0 ? 'empty' : 'ready',
    error,
    reload,
  };
}

/**
 * Every source any revision of the deck cited, once each, newest revision
 * first — the editor's picker options before anything is typed. The editor
 * puts the open spec's own citations ahead of these.
 */
export function deckSourceOptions(
  revisions: readonly PresentationRevisionView[],
): Array<{ documentId: string; title: string; kind?: 'document' | 'transcript' }> {
  const seen = new Set<string>();
  const out: Array<{ documentId: string; title: string; kind?: 'document' | 'transcript' }> = [];
  for (const revision of [...revisions].reverse()) {
    for (const source of revision.sources ?? []) {
      if (seen.has(source.documentId)) continue;
      seen.add(source.documentId);
      out.push({ documentId: source.documentId, title: source.title, ...(source.kind ? { kind: source.kind } : {}) });
    }
  }
  return out;
}

/**
 * Every slide of ONE revision, as object URLs.
 *
 * Scoped to the revision on screen: switching revisions revokes what the
 * previous one held, so a twelve-slide deck with four attempts never holds
 * forty-eight images.
 */
export function useSlidePreviews(
  documentId: string,
  revision: PresentationRevisionView | undefined,
  idToken: string | null,
): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const held = useRef(new Map<string, string>());
  const revisionId = revision?.id;
  const slideKey = (revision?.slides ?? []).map((slide) => slide.id).join(' ');

  useEffect(() => {
    for (const url of held.current.values()) URL.revokeObjectURL(url);
    held.current.clear();
    setUrls({});
    if (!revisionId || !idToken) return undefined;
    const controller = new AbortController();
    let live = true;
    const slides = (revision?.slides ?? []).slice(0, MAX_SLIDE_PREVIEWS);
    void Promise.all(slides.map(async (slide) => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/slides/${encodeURIComponent(slide.id)}.svg`,
          { headers: { authorization: `Bearer ${idToken}` }, signal: controller.signal },
        );
        if (!res.ok) return;
        const blob = await res.blob();
        if (!live) return;
        const url = URL.createObjectURL(blob);
        held.current.set(slide.id, url);
        setUrls((current) => ({ ...current, [slide.id]: url }));
      } catch {
        // An unreadable slide stays unreadable; the view says so per slide.
      }
    }));
    return () => { live = false; controller.abort(); };
    // `revision.slides` is a fresh array each render; its ids are the identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, revisionId, slideKey, idToken]);

  useEffect(() => {
    const map = held.current;
    return () => {
      for (const url of map.values()) URL.revokeObjectURL(url);
      map.clear();
    };
  }, []);

  return urls;
}


/** The editor offer as last decided: for which document, and whether. */
export interface EditOffer {
  documentId?: string;
  canEdit: boolean;
}

/**
 * The next edit offer. `listedAsOwn` is what the documents list says right
 * now: `true`/`false` when it lists the document, `undefined` when it does
 * not. The list empties on every gateway reconnect (`useDocuments` resets on
 * a connection-state change), and dropping the offer then unmounts the editor
 * — its unsaved spec and its Undo with it — only to mount it again a moment
 * later on the saved revision. So an unlisted document keeps the offer it
 * had; only a list that names the document (or a different document) decides.
 */
export function nextEditOffer(prev: EditOffer, documentId: string | undefined, listedAsOwn: boolean | undefined): EditOffer {
  if (documentId !== prev.documentId) return { documentId, canEdit: listedAsOwn ?? false };
  if (listedAsOwn === undefined || listedAsOwn === prev.canEdit) return prev;
  return { documentId, canEdit: listedAsOwn };
}

/** `nextEditOffer`, held across renders. */
export function useStickyEditOffer(documentId: string | undefined, listedAsOwn: boolean | undefined): boolean {
  const offer = useRef<EditOffer>({ canEdit: false });
  offer.current = nextEditOffer(offer.current, documentId, listedAsOwn);
  return offer.current.canEdit;
}
