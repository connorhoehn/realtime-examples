// frontend/src/components/doc-editor/PresentationDocumentPage.tsx
//
// `/documents/<id>` for a generated deck.
//
// A presentation is not a CRDT document — it is a `DeckSpec` the server
// validates and renders — so this route does not open the collaborative
// editor. It opens one of two deck surfaces:
//
//   `PresentationEditor`  when the viewer may write revisions
//   `PresentationView`    when they may only read one
//
// Which of those it is comes from the caller as `canEdit`, and the only thing
// that gate protects is the offer: `POST …/revisions` re-decides authorization
// on the server, so a reader who reaches the editor some other way still
// cannot save. Offering an editor whose Save always 403s is the thing worth
// avoiding.
//
// ## Why the bytes are fetched rather than linked
//
// Both platform routes answer `private, no-store` behind a bearer:
// `/revisions/:rev/slides/:slideId.svg` serves the preview inert (its own CSP,
// `nosniff`, no framing) and `/revisions/:rev/file` serves the `.pptx` as an
// attachment. Neither has an address a browser could request on its own, so
// each is fetched with the same bearer as every other platform call and held
// as an object URL for exactly as long as it is on screen. This is the same
// treatment `work-graph/previews.tsx` gives revision previews, for the same
// reason.
//
// ## Inside the Documents shell
//
// Under the Documents route both surfaces sit in the library `EditorShell`
// (the route's crumbs, title and tabs from `useEditorShellBinding()`): the
// editor frames itself (see `PresentationEditorPage`), and the reading view
// is the shell's surface with no tab row — a reader has one thing to look at.
// `?present=1` opens the reading view directly, for a link to the deck as it
// is presented.
//
// ## What it will not do
//
// If a slide's SVG cannot be read, that slide renders as absent. It does not
// fall back to a placeholder, because a placeholder in a deck is
// indistinguishable from a slide the generator produced empty.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, ImageLightbox } from '@connorhoehn/ui-components/shared';
import { EditorShell, FollowModeBar, PresentationView, type PresentationRevision, type PresentationSourceOption } from '@connorhoehn/ui-components/doc-editor';
import { useEditorShellBinding } from './editorShellBinding';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import { DeckPresenceSource, EMPTY_DECK_PRESENCE, type DeckPresence } from './useDeckPresence';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { PresentationEditorPage } from './PresentationEditorPage';
import { deckSourceOptions, usePresentationDocument, useSlidePreviews } from './presentationDocument';

export interface PresentationDocumentPageProps {
  documentId: string;
  idToken: string | null;
  /** Whether this viewer may write revisions. Read-only when absent or false. */
  canEdit?: boolean;
  /** Who to ask for access when this reader may not open the deck. */
  ownerName?: string | null;
  /** The Documents explorer's search, so a citation names a real document. */
  onSearchSources?: (query: string) => PresentationSourceOption[] | Promise<PresentationSourceOption[]>;
  className?: string;
}

export function PresentationDocumentPage({ documentId, idToken, canEdit = false, ownerName, onSearchSources, className }: PresentationDocumentPageProps) {
  const binding = useEditorShellBinding();
  const [searchParams, setSearchParams] = useSearchParams();
  // A deep link (the activity pane's "Open presentation", a reference card)
  // names the revision and slide the reader had open: `?revision=&anchor=`.
  const [revisionId, setRevisionId] = useState<string | null>(() => searchParams.get('revision'));
  // The picked revision is read on its own when the newest page does not hold it.
  const presentation = usePresentationDocument({ documentId, idToken, focusRevisionId: revisionId });
  const olderRevisions = useMemo(
    () => (presentation.olderCount > 0
      ? { count: presentation.olderCount, loading: presentation.loadingOlder, onLoad: presentation.loadOlder }
      : undefined),
    [presentation.olderCount, presentation.loadingOlder, presentation.loadOlder],
  );
  const pendingAnchor = useRef<string | null>(searchParams.get('anchor'));
  // An editor who asked for the reading surface — or a `?present=1` link.
  const [reading, setReadingState] = useState(() => searchParams.get('present') === '1');
  const setReading = useCallback((next: boolean) => {
    setReadingState(next);
    if (!next && searchParams.get('present')) {
      setSearchParams((prev) => { const out = new URLSearchParams(prev); out.delete('present'); return out; }, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [slideIndex, setSlideIndex] = useState(1);
  // Readers are present too: who is on the deck, and on which slide.
  const gateway = useGatewayOptional();
  const [deckPresence, setDeckPresence] = useState<DeckPresence>(EMPTY_DECK_PRESENCE);
  const [followingId, setFollowingId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; caption?: string } | null>(null);

  // Newest until the reader picks one; a pick that outlives its revision falls
  // back rather than showing an empty stage.
  const revision = presentation.revisions.find((candidate) => candidate.id === revisionId)
    ?? presentation.revisions[presentation.revisions.length - 1];
  const previews = useSlidePreviews(documentId, revision, idToken);

  const revisionSlides = revision?.slides;
  useEffect(() => {
    const anchor = pendingAnchor.current;
    const anchored = anchor ? (revisionSlides?.findIndex((slide) => slide.id === anchor) ?? -1) : -1;
    if (anchored !== -1) pendingAnchor.current = null;
    setSlideIndex(anchored === -1 ? 1 : anchored + 1);
    // Only a change of revision moves the stage (its slides arrive with it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision?.id]);

  const viewedSlideId = revisionSlides?.[slideIndex - 1]?.id ?? null;
  const slideTitleOf = useCallback((slideId: string) => {
    const index = revisionSlides?.findIndex((slide) => slide.id === slideId) ?? -1;
    return index === -1 ? undefined : `Slide ${index + 1} · ${revisionSlides![index]!.title || 'Untitled slide'}`;
  }, [revisionSlides]);
  const showViewerSlide = useCallback((slideId: string | undefined) => {
    const index = slideId ? (revisionSlides?.findIndex((slide) => slide.id === slideId) ?? -1) : -1;
    if (index !== -1) setSlideIndex(index + 1);
  }, [revisionSlides]);
  const jumpToViewer = useCallback((id: string) => {
    showViewerSlide(deckPresence.viewers.find((viewer) => viewer.id === id)?.slideId);
  }, [deckPresence.viewers, showViewerSlide]);
  // Following: their slide changes → ours does.
  const followedSlideId = followingId ? deckPresence.viewers.find((viewer) => viewer.id === followingId)?.slideId : undefined;
  useEffect(() => { showViewerSlide(followedSlideId); }, [followedSlideId, showViewerSlide]);

  const viewRevisions = useMemo<PresentationRevision[]>(
    () => presentation.revisions.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      createdAt: candidate.createdAt,
      slides: candidate.slides.map((slide) => {
        const src = candidate.id === revision?.id ? previews[slide.id] : undefined;
        return {
          id: slide.id,
          index: slide.index,
          title: slide.title,
          // Absent stays absent — no placeholder stands in for a slide.
          ...(src ? { preview: <img src={src} alt={slide.title} className="max-h-[60vh] w-full object-contain" /> } : {}),
        };
      }),
    })),
    [presentation.revisions, previews, revision?.id],
  );

  /**
   * The `.pptx` for ONE revision, through the same bearer as everything else.
   *
   * Takes the revision rather than reading the one on screen, because the
   * editor's Download belongs to the revision being EDITED, which is not
   * always the newest.
   */
  const downloadRevision = useCallback((targetRevisionId: string) => {
    if (!idToken) return;
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(targetRevisionId)}/file`,
          { headers: { authorization: `Bearer ${idToken}` } },
        );
        if (!res.ok) throw new Error(`the file answered ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${presentation.title.replace(/[^\w.-]+/g, '-')}-${targetRevisionId}.pptx`;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      } catch {
        // The button stays; nothing is claimed to have downloaded.
      }
    })();
  }, [documentId, idToken, presentation.title]);

  const openPreview = useCallback((slideId: string) => {
    const src = previews[slideId];
    const slide = revision?.slides.find((candidate) => candidate.id === slideId);
    if (!src || !slide) return;
    setLightbox({ src, alt: slide.title, caption: `${presentation.title} · ${revision?.label} · Slide ${slide.index}` });
  }, [previews, revision, presentation.title]);

  const deckSources = useMemo(() => deckSourceOptions(presentation.revisions), [presentation.revisions]);

  const unreadable = revision
    ? revision.slides.filter((slide) => !previews[slide.id]).length
    : 0;

  // An empty notice box is a claim that something needed saying, so the two
  // things that can go in one are assembled first and the prop is omitted when
  // neither applies.
  const notice = unreadable > 0 || (canEdit && reading) ? (
    <>
      {unreadable > 0
        ? `${unreadable} of ${revision?.slides.length} slide previews could not be read. The .pptx download is unaffected.`
        : null}
      {canEdit && reading ? (
        <Button size="sm" variant="ghost" onClick={() => setReading(false)} data-testid="presentation-back-to-editing">
          Back to editing
        </Button>
      ) : null}
    </>
  ) : null;

  // `empty` is an editable state, not a failure: a deck created blank has no
  // revisions until its first Save, and that is exactly what the editor is
  // for. Only `loading` and `error` have nothing to open.
  const editing = canEdit && !reading && (presentation.state === 'ready' || presentation.state === 'empty');

  if (editing) {
    return (
      <PresentationEditorPage
        documentId={documentId}
        idToken={idToken}
        initialRevisionId={searchParams.get('revision')}
        initialSlideId={searchParams.get('anchor')}
        title={presentation.title}
        revisions={presentation.revisions}
        {...(olderRevisions ? { olderRevisions } : {})}
        reload={presentation.reload}
        // What any revision of this deck cited, so the picker offers a source
        // an older revision used even after the current spec dropped it.
        sources={deckSources}
        {...(onSearchSources ? { onSearchSources } : {})}
        onDownloadRevision={downloadRevision}
        onOpenPresentationView={() => setReading(true)}
        className={className}
      />
    );
  }

  const view = (
    <>
      <PresentationView
        title={presentation.title}
        revisions={viewRevisions}
        {...(olderRevisions ? { olderRevisions } : {})}
        revisionId={revision?.id ?? ''}
        onRevisionChange={setRevisionId}
        slideIndex={slideIndex}
        onSlideChange={setSlideIndex}
        onDownload={revision ? () => downloadRevision(revision.id) : undefined}
        onOpenPreview={openPreview}
        // A revision picked from the older list shows its slides once they are read.
        state={presentation.state === 'ready' && revision?.slidesLoaded === false ? 'loading' : presentation.state}
        ownerName={ownerName ?? null}
        {...(presentation.error ? { errorMessage: presentation.error } : {})}
        onRetry={presentation.reload}
        {...(notice ? { notice } : {})}
        className={binding ? 'min-h-0 flex-1 p-4' : className}
        data-testid="presentation-document"
      />
      {/* The app's own viewer: these bytes are a `no-store` object URL only
          this document holds, so a new tab would have nothing to open. */}
      <ImageLightbox
        images={lightbox ? [lightbox] : []}
        openIndex={lightbox ? 0 : null}
        onClose={() => setLightbox(null)}
      />
    </>
  );

  const presenceSource = gateway ? (
    <DeckPresenceSource
      documentId={documentId}
      selectedSlideId={viewedSlideId}
      slideTitle={slideTitleOf}
      onChange={setDeckPresence}
    />
  ) : null;
  // The same bar the editor and the page editor show while following: who,
  // and Stop. Following ends here too if they leave (the viewer is gone).
  const followed = followingId ? deckPresence.viewers.find((viewer) => viewer.id === followingId) : undefined;
  const followBar = followed ? (
    <FollowModeBar
      followingUserId={followed.id}
      participants={deckPresence.viewers.map((viewer) => ({
        clientId: viewer.clientId, userId: viewer.id, displayName: viewer.name, color: viewer.color ?? '', mode: 'reader' as const, currentSectionId: null,
      }))}
      onStopFollow={() => setFollowingId(null)}
    />
  ) : null;
  if (!binding) return <>{presenceSource}{followBar}{view}</>;
  const { tabs: _tabs, activeTab: _tab, onTabChange: _onTab, ...shell } = binding.shell;
  const viewers = deckPresence.viewers;
  return (
    <EditorShell
      {...shell}
      {...(viewers.length > 0 ? {
        participants: viewers,
        onParticipantClick: jumpToViewer,
        onFollowParticipant: (id: string) => setFollowingId((current) => (current === id ? null : id)),
        followingParticipantId: followingId,
      } : {})}
      title={shell.title || presentation.title}
      surface="plain"
      className={className}
    >
      {presenceSource}
      {followBar}
      {view}
    </EditorShell>
  );
}

export default PresentationDocumentPage;
