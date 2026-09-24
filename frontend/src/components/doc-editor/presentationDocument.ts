// frontend/src/components/doc-editor/presentationDocument.ts
//
// Reading a generated deck: its revisions, and one revision's slide previews.
//
// `/revisions` lists what exists; `/revisions/:rev/slides` answers every slide
// of one revision in one response (NFR #6: one auth pass, not one per slide).
// Both sit behind a bearer, so neither has an address a browser could request
// on its own: the markup is turned into object URLs, held per revision in a
// small shared cache (a revision never changes) and revoked on eviction.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDeckReviseStatus } from '@connorhoehn/realtime-modules/client';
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
  /**
   * False for a revision a paged list named without its slide list (every one
   * but the head): `slides` is empty until `focusRevisionId` reads it.
   * Absent means true (a full list, a test fixture).
   */
  slidesLoaded?: boolean;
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

/** One page of `GET …/revisions?limit=` — newest first, summaries (the head alone with slides). */
interface PresentationRevisionPage {
  documentId: string;
  title: string;
  type: string;
  /** Absent from a replica that predates paging: then `revisions` is the whole list, oldest first. */
  total?: number;
  revisions: Array<Omit<PresentationRevisionView, 'slides'> & { slides?: PresentationRevisionView['slides'] }>;
  nextCursor?: string | null;
}

/** How many slide previews are held at once. A deck, not an image cache. */
export const MAX_SLIDE_PREVIEWS = 40;

/**
 * Revisions per page of the list (NFR revision paging, Loop 30). A deck keeps
 * every revision (v24+ is common), and the unpaged list grew with each — every
 * revision's slide list, one manifest blob per older revision. A page is the
 * newest ten, summary fields only.
 */
export const REVISION_PAGE_SIZE = 10;

export interface UsePresentationOptions {
  documentId: string;
  idToken: string | null;
  /**
   * A revision this view must be able to show even when it is older than the
   * pages in hand (a `?revision=` link, a run card's written revision, a pick
   * from the older list): its summary and slide list are read on their own.
   */
  focusRevisionId?: string | null;
}

export interface PresentationState {
  title: string;
  /** Oldest first, as the unpaged list always was — but only the pages read so far. */
  revisions: PresentationRevisionView[];
  /** Every revision the deck has, read or not. */
  total: number;
  /** Revisions older than the oldest in hand; `loadOlder` reads the next page of them. */
  olderCount: number;
  loadingOlder: boolean;
  loadOlder: () => void;
  /**
   * `no-access`: the revisions answered 403/404. The platform answers a deck
   * this reader may not open with the same 404 as a missing one (NFR #135), so
   * both read "You don't have access — ask <owner> to share it", never a code.
   */
  state: 'loading' | 'ready' | 'empty' | 'error' | 'no-access';
  error: string | null;
  reload: () => void;
}

/** A page's revision as the views take it: `slides` always an array, `slidesLoaded` saying whether it is real. */
function viewOf(revision: PresentationRevisionPage['revisions'][number]): PresentationRevisionView {
  return { ...revision, slides: revision.slides ?? [], slidesLoaded: Array.isArray(revision.slides) };
}

/** Oldest first, one entry per id; a later copy (with its slides) wins. */
function mergeRevisions(...lists: PresentationRevisionView[][]): PresentationRevisionView[] {
  const byId = new Map<string, PresentationRevisionView>();
  for (const list of lists) {
    for (const revision of list) {
      const held = byId.get(revision.id);
      byId.set(revision.id, held && held.slidesLoaded && !revision.slidesLoaded ? held : revision);
    }
  }
  const number = (id: string) => Number(/^v(\d+)$/.exec(id)?.[1] ?? NaN);
  return [...byId.values()].sort((a, b) => {
    const na = number(a.id);
    const nb = number(b.id);
    return Number.isNaN(na) || Number.isNaN(nb) ? a.createdAt.localeCompare(b.createdAt) : na - nb;
  });
}

export function usePresentationDocument({ documentId, idToken, focusRevisionId }: UsePresentationOptions): PresentationState {
  // `paged`: the ids the list pages named, newest back to the oldest read —
  // what `before=` continues from. A focused revision is held but not paged, so
  // reading v5 on its own never makes v6…v18 look already read.
  const [data, setData] = useState<{ title: string; total: number; revisions: PresentationRevisionView[]; paged: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [noAccess, setNoAccess] = useState(false);
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);
  const base = `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions`;

  useEffect(() => {
    if (!idToken) return undefined;
    const controller = new AbortController();
    let live = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`${base}?limit=${REVISION_PAGE_SIZE}`, { headers: { authorization: `Bearer ${idToken}` }, signal: controller.signal });
        if (res.status === 403 || res.status === 404) {
          if (!live) return;
          setData(null);
          setNoAccess(true);
          setError(null);
          return;
        }
        if (!res.ok) throw new Error(`The presentation could not be read (the server answered ${res.status}).`);
        const body = await res.json() as PresentationRevisionPage;
        if (!live) return;
        const paged = typeof body.total === 'number';
        const page = (paged ? [...body.revisions].reverse() : body.revisions).map(viewOf);
        // A reload (a new revision, a save) re-reads the newest page and keeps
        // the older ones already read — a revision never changes.
        setData((held) => ({
          title: body.title,
          total: paged ? body.total! : page.length,
          revisions: mergeRevisions(held?.revisions ?? [], page),
          paged: [...new Set([...(held?.paged ?? []), ...page.map((revision) => revision.id)])],
        }));
        setNoAccess(false);
        setError(null);
      } catch (err) {
        if (!live || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'The presentation could not be read');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [base, idToken, generation]);

  // A new document: nothing of the last one's pages carries over.
  useEffect(() => { setData(null); }, [documentId]);

  const pagedRevisions = data ? data.revisions.filter((revision) => data.paged.includes(revision.id)) : [];
  const olderCount = data ? Math.max(0, data.total - pagedRevisions.length) : 0;
  const cursor = olderCount > 0 ? pagedRevisions[0]?.id ?? null : null;
  const loadOlder = useCallback(() => {
    if (!idToken || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    void (async () => {
      try {
        const res = await fetch(`${base}?limit=${REVISION_PAGE_SIZE}&before=${encodeURIComponent(cursor)}`, { headers: { authorization: `Bearer ${idToken}` } });
        if (!res.ok) throw new Error(`Older revisions could not be read (the server answered ${res.status}).`);
        const body = await res.json() as PresentationRevisionPage;
        const page = [...body.revisions].reverse().map(viewOf);
        setData((held) => (held ? {
          ...held,
          revisions: mergeRevisions(held.revisions, page),
          paged: [...new Set([...held.paged, ...page.map((revision) => revision.id)])],
        } : held));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Older revisions could not be read');
      } finally {
        setLoadingOlder(false);
      }
    })();
  }, [base, idToken, cursor, loadingOlder]);

  // The one revision this view must show: read its summary and slide list
  // (`GET …/revisions/:rev`) when the pages in hand lack it or its slides.
  const focus = focusRevisionId ? data?.revisions.find((revision) => revision.id === focusRevisionId) : undefined;
  const needsFocus = !!focusRevisionId && !!data && !focus?.slidesLoaded;
  useEffect(() => {
    if (!needsFocus || !idToken || !focusRevisionId) return undefined;
    let live = true;
    void (async () => {
      try {
        const res = await fetch(`${base}/${encodeURIComponent(focusRevisionId)}`, { headers: { authorization: `Bearer ${idToken}` } });
        if (!res.ok || !live) return;
        const body = await res.json() as { revision?: PresentationRevisionPage['revisions'][number] };
        if (!body.revision || !live) return;
        const one = viewOf(body.revision);
        setData((held) => (held ? { ...held, revisions: mergeRevisions(held.revisions, [one]) } : held));
      } catch {
        // An unreadable revision stays as the page listed it.
      }
    })();
    return () => { live = false; };
  }, [base, idToken, focusRevisionId, needsFocus]);

  // NFR #15: a revision written while the page is open — a `/deck` run, a
  // revise, another tab's save — arrives on `pipeline:run:deck-revise:<id>`
  // (Redis relay and MQ, one frame per socket whichever gateway replica holds
  // it) and re-reads the list once. A revision already listed does nothing.
  const { lastWritten } = useDeckReviseStatus(documentId);
  const writtenId = lastWritten?.revisionId;
  const listed = !!writtenId && !!data?.revisions.some((revision) => revision.id === writtenId);
  useEffect(() => {
    if (writtenId && !listed) reload();
    // Only a newly named revision re-reads; the list it brings settles `listed`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writtenId]);

  const revisions = data?.revisions ?? [];
  const total = data?.total ?? 0;
  return {
    title: data?.title ?? 'Presentation',
    revisions,
    total,
    olderCount,
    loadingOlder,
    loadOlder,
    state: loading && !data ? 'loading'
      : noAccess && !data ? 'no-access'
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

/** One revision's slides as object URLs, shared by every view that shows it. */
interface HeldRevision {
  urls: Record<string, string>;
  /** Views showing it now; an entry in use is never evicted. */
  refs: number;
  /** The one request in flight for it, so two views never ask twice. */
  loading?: Promise<Record<string, string>>;
}

/**
 * How many revisions stay held once nothing shows them. A revision is
 * immutable, so going back to one (the editor after the deck card, v2 after
 * v3) costs no request at all — NFR #6. Past this many, the least recently
 * used unshown revision's object URLs are revoked.
 */
export const HELD_REVISIONS = 12;
const heldRevisions = new Map<string, HeldRevision>();
let heldFor: string | null = null;

function evictUnshown(): void {
  for (const [key, entry] of heldRevisions) {
    if (heldRevisions.size <= HELD_REVISIONS) return;
    if (entry.refs > 0 || entry.loading) continue;
    for (const url of Object.values(entry.urls)) URL.revokeObjectURL(url);
    heldRevisions.delete(key);
  }
}

/** Whose token this is, so a second person on the same tab never reads the first one's slides. */
function tokenSubject(idToken: string | null): string | undefined {
  try {
    const payload = idToken?.split('.')[1];
    if (!payload) return undefined;
    const sub = (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : undefined;
  } catch {
    return undefined;
  }
}

/** Drops every held slide (sign-out, another person signing in, tests). */
export function releaseHeldSlidePreviews(): void {
  for (const entry of heldRevisions.values()) for (const url of Object.values(entry.urls)) URL.revokeObjectURL(url);
  heldRevisions.clear();
}

async function loadRevisionSlides(documentId: string, revisionId: string, slideIds: string[], idToken: string): Promise<Record<string, string>> {
  // Every slide in one answer: one auth pass on the platform, not one per slide.
  const res = await fetch(
    `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/slides`,
    { headers: { authorization: `Bearer ${idToken}` } },
  );
  // A platform replica that predates the batch route (a rolling deploy, or a
  // replica scaled from an older image) answers Express's HTML 404: read the
  // slides one by one from it instead of showing none.
  if (res.status === 404 && !(res.headers?.get?.('content-type') ?? '').includes('json')) {
    return loadSlidesOneByOne(documentId, revisionId, slideIds, idToken);
  }
  if (!res.ok) throw new Error(`slides ${res.status}`);
  const body = await res.json() as { slides?: Array<{ id?: unknown; svg?: unknown; contentType?: unknown }> };
  const urls: Record<string, string> = {};
  for (const slide of body.slides ?? []) {
    if (typeof slide.id !== 'string' || typeof slide.svg !== 'string') continue;
    // Shown through <img>, which runs nothing inside an SVG.
    urls[slide.id] = URL.createObjectURL(new Blob([slide.svg], { type: 'image/svg+xml' }));
  }
  return urls;
}

async function loadSlidesOneByOne(documentId: string, revisionId: string, slideIds: string[], idToken: string): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  await Promise.all(slideIds.map(async (slideId) => {
    try {
      const res = await fetch(
        `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/slides/${encodeURIComponent(slideId)}.svg`,
        { headers: { authorization: `Bearer ${idToken}` } },
      );
      if (res.ok) urls[slideId] = URL.createObjectURL(await res.blob());
    } catch {
      // An unreadable slide stays unreadable; the view says so per slide.
    }
  }));
  return urls;
}

/**
 * Every slide of ONE revision, as object URLs.
 *
 * One request per revision (`GET …/revisions/:rev/slides`), held in a small
 * module cache keyed by document and revision: the deck card, the editor and a
 * revision switch back all reuse it without a request. Object URLs are revoked
 * when the revision is evicted, or all at once when the signed-in person
 * changes.
 */
export function useSlidePreviews(
  documentId: string,
  revision: PresentationRevisionView | undefined,
  idToken: string | null,
): Record<string, string> {
  const subject = tokenSubject(idToken);
  const revisionId = revision?.id;
  const key = documentId && revisionId ? `${documentId}\u0000${revisionId}` : '';
  const [urls, setUrls] = useState<Record<string, string>>(() => (key ? heldRevisions.get(key)?.urls ?? {} : {}));
  const slideKey = (revision?.slides ?? []).slice(0, MAX_SLIDE_PREVIEWS).map((slide) => slide.id).join(' ');

  useEffect(() => {
    if (!idToken) { if (heldFor) releaseHeldSlidePreviews(); heldFor = null; }
    else if (subject && heldFor && heldFor !== subject) releaseHeldSlidePreviews();
    if (subject) heldFor = subject;
    if (!key || !idToken || !revisionId) { setUrls({}); return undefined; }
    let entry = heldRevisions.get(key);
    if (!entry) { entry = { urls: {}, refs: 0 }; heldRevisions.set(key, entry); }
    // Most recently used last, so eviction walks the oldest first.
    heldRevisions.delete(key);
    heldRevisions.set(key, entry);
    entry.refs += 1;
    const held = entry;
    let live = true;
    if (Object.keys(held.urls).length > 0) {
      setUrls(held.urls);
    } else {
      setUrls({});
      held.loading ??= loadRevisionSlides(documentId, revisionId, slideKey ? slideKey.split(' ') : [], idToken)
        .then((loaded) => { held.urls = loaded; return loaded; })
        .catch(() => ({} as Record<string, string>))
        .finally(() => { held.loading = undefined; });
      void held.loading.then((loaded) => { if (live) setUrls(loaded); });
    }
    return () => {
      live = false;
      held.refs -= 1;
      // A failed load leaves nothing worth keeping; the next view retries.
      if (held.refs <= 0 && !held.loading && Object.keys(held.urls).length === 0) heldRevisions.delete(key);
      evictUnshown();
    };
    // `revision.slides` is a fresh array each render; its ids are the identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, slideKey, idToken, subject]);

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
