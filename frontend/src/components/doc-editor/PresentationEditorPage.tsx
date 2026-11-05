// frontend/src/components/doc-editor/PresentationEditorPage.tsx
//
// The writing end of `/documents/<id>` for a presentation.
//
// The thing being edited is a `DeckSpec` — the contract the server validates
// and renders to `.pptx` — so this page's whole job is to keep one spec, hand
// it to the library's `PresentationEditor`, and move it between the three
// platform routes that act on it:
//
//   GET  …/revisions/:rev/spec  reopens what a revision was rendered from
//   POST /api/deck/preview      draws it, debounced, keeping nothing
//   POST /api/deck/revise       the agent box: an instruction → an edited spec
//   POST …/revisions            files it as the next revision
//
// ## The agent box
//
// The editor's composer under the stage posts the current spec, the slide on
// the stage (when scoped to it) and the deck's sources to `/api/deck/revise`.
// The answer is applied through the same `setSpec` a keystroke uses, so the
// preview redraws and Save is still the step that writes a revision. The spec
// from before the agent's edit is held for one Undo; any hand edit after it
// drops that snapshot, because undoing would also throw the hand edit away.
//
// ## The preview is the generator's
//
// Every picture on this page came out of the same renderer that writes the
// `.pptx`. Nothing is drawn locally, because a locally drawn preview is a
// second opinion about the spec and the point of a preview is that it is not.
//
// ## Inside the Documents shell (WS3)
//
// Under the Documents route the editor hands its parts to the library
// `EditorShell` through `renderFrame`: the slides toolbar goes in the shell's
// toolbar row, the revision tabs / Save / Download in its head, the filmstrip
// + 16:9 stage + speaker notes as the surface, and the agent box (or, once WS4
// mounts it, the host's composer dock via `footer`) floats at the bottom. The
// route's half — crumbs, title and rename, tabs — comes from
// `useEditorShellBinding()`. Outside the route (tests, an embed) the binding
// is null and the editor stacks its own chrome as before.
//
// Present, in the shell, shows the deck being edited in `PresentationView`
// from the SVGs this page already holds (the last `/api/deck/preview`), so it
// costs no request and shows unsaved edits; the editor stays mounted
// underneath, so Back to editing loses nothing.
//
// ## A revision without a spec
//
// Revisions written before specs were kept answer 404 on `/spec`. That is not
// an error to retry — there is nothing to reopen — so the page says so and
// offers the read-only view instead of reconstructing a spec from the
// revision's pictures, which would be a different deck wearing the same label.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  type PresenceUser,
} from '@connorhoehn/ui-components/shared';
import {
  EditorShell,
  PresentationEditor,
  PresentationView,
  nextRevisionLabel,
  svgDataUri,
  type DocumentSaveState,
  type PresentationEditorFrame,
  type PresentationPreview,
  type PresentationRevision,
  type DeckSpec,
  type PresentationEditorRevision,
  type PresentationSourceOption,
} from '@connorhoehn/ui-components/doc-editor';
import { DeckRevisionConflictError, fetchRevisionSpec, reviseSourceRefs, saveDeckRevision, useDeckPreview } from './deckApi';
import { useDeckAgent } from './useDeckAgent';
import { DeckPresenceSource, EMPTY_DECK_PRESENCE, type DeckPresence } from './useDeckPresence';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import { FollowModeBar, type OlderRevisions } from '@connorhoehn/ui-components/doc-editor';
import { ContextComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { usePresentationComposer, type UsePresentationComposerOptions } from './usePresentationComposer';
import { useEditorShellBinding, type EditorShellBinding } from './editorShellBinding';
import { blankDeckSpec } from './useCreatePresentation';
import { useOptionalIdentity } from '../../contexts/IdentityContext';
import { deckHeadingSubtitle, type PresentationRevisionView } from './presentationDocument';

export interface PresentationEditorPageProps {
  documentId: string;
  idToken: string | null;
  title: string;
  revisions: readonly PresentationRevisionView[];
  /** The list is a page of a longer history: the picker offers the next older page. */
  olderRevisions?: OlderRevisions;
  /** Re-reads the revision list after a save, so the new tab appears. */
  reload: () => void;
  /** The deck's own inputs, offered before anything is typed. */
  sources: readonly PresentationSourceOption[];
  onSearchSources?: (query: string) => PresentationSourceOption[] | Promise<PresentationSourceOption[]>;
  /** The `.pptx` for ONE revision — the one being edited, not the newest. */
  onDownloadRevision?: (revisionId: string) => void;
  /** Present outside the Documents shell (the page's reading view). Inside it, Present is in-page. */
  onOpenPresentationView?: () => void;
  /**
   * `?revision=&anchor=` from a link (Active Now's "Open presentation"): the
   * revision to open and the slide to put on the stage. The reader view
   * honoured them; the owner's editor opened the newest revision on slide 1
   * (live 2026-09-23). An unknown revision falls back to the newest.
   */
  initialRevisionId?: string | null;
  initialSlideId?: string | null;
  className?: string;
}

/** One-tap instructions beside the agent box's scope toggle. */
export const DECK_INSTRUCT_HINTS = ['Make the title shorter', 'Tighten the bullets', 'Add speaker notes'] as const;

/** The newest revision that can actually be reopened. */
export function newestEditableRevision(
  revisions: readonly PresentationRevisionView[],
): PresentationRevisionView | undefined {
  for (let index = revisions.length - 1; index >= 0; index -= 1) {
    const candidate = revisions[index]!;
    if (candidate.hasSpec !== false) return candidate;
  }
  return undefined;
}

/** The citations a revision declared, as the editor's source picker offers them. */
export function revisionSourceOptions(
  revision: PresentationRevisionView | undefined,
): PresentationSourceOption[] {
  return (revision?.sources ?? []).map((source) => ({
    documentId: source.documentId,
    title: source.title,
    ...(source.kind ? { kind: source.kind } : {}),
  }));
}

/**
 * The citations the open spec carries, as picker options. They lead the list
 * because the spec read names a transcript the way a person would ("Call with
 * Connor Hoehn & Frank Davis") even when the revision list still holds the
 * call's wire id from before that fix — the first title for an id wins.
 */
export function specSourceOptions(spec: DeckSpec | null): PresentationSourceOption[] {
  const seen = new Set<string>();
  const options: PresentationSourceOption[] = [];
  for (const slide of spec?.slides ?? []) {
    for (const source of slide.sources) {
      if (seen.has(source.documentId)) continue;
      seen.add(source.documentId);
      options.push({ documentId: source.documentId, title: source.title });
    }
  }
  return options;
}

/**
 * What the deck renders from, without the speaker notes' words.
 *
 * Notes go into the .pptx notes pane, never onto a slide, so typing them must
 * not cost a `/api/deck/preview` render per pause. Whether a slide HAS notes
 * stays in the key: the preview's "has no speaker notes" warning depends on it.
 */
export function deckRenderKey(spec: DeckSpec): string {
  return JSON.stringify({
    ...spec,
    slides: spec.slides.map(({ notes, ...slide }) => ({ ...slide, hasNotes: !!notes?.trim() })),
  });
}

/**
 * The deck being edited as `PresentationView` reads it — the current spec's
 * rendered SVGs, not a saved revision's, so Present shows unsaved edits and
 * fetches nothing.
 */
export function presentingRevisions(
  spec: DeckSpec,
  preview: PresentationPreview,
  label: string,
): PresentationRevision[] {
  const rendered = typeof preview === 'object' && 'slides' in preview ? preview.slides : [];
  const svgs = new Map(rendered.map((slide) => [slide.id, slide.svg]));
  const own = new Set(spec.slides.map((slide) => slide.id));
  // The renderer's appended slides (Sources) present after the deck's own,
  // numbered on — the same count the revision, the reader and the .pptx have.
  const generated = rendered.filter((slide) => slide.generated && !own.has(slide.id));
  return [{
    id: 'editing',
    label,
    slides: [
      ...spec.slides.map((slide, index) => {
        const uri = svgDataUri(svgs.get(slide.id));
        const title = slide.title || `Slide ${index + 1}`;
        return {
          id: slide.id,
          index: index + 1,
          title,
          ...(uri ? { preview: <img src={uri} alt={title} className="max-h-[70vh] w-full object-contain" /> } : {}),
        };
      }),
      ...generated.map((slide, offset) => {
        const index = spec.slides.length + offset + 1;
        const uri = svgDataUri(slide.svg);
        const title = slide.title || `Slide ${index}`;
        return {
          id: slide.id,
          index,
          title,
          ...(uri ? { preview: <img src={uri} alt={title} className="max-h-[70vh] w-full object-contain" /> } : {}),
        };
      }),
    ],
  }];
}

/**
 * The deck's composer: ui-components' ContextComposer (a `document` context)
 * with the deck agent's app wiring (usePresentationComposer) — the page
 * composer's idle row, card and Send. Its own component so the composer's
 * state lives as long as the editor's footer shows it.
 */
function PresentationComposer(options: UsePresentationComposerOptions) {
  const composer = usePresentationComposer(options);
  return (
    <ContextComposer
      context={{ kind: 'document', id: options.documentId, title: options.deckTitle }}
      {...composer}
      data-testid="presentation-composer-dock"
      composerTestId="presentation-composer"
    />
  );
}

export function PresentationEditorPage({
  documentId,
  idToken,
  title,
  revisions,
  olderRevisions,
  reload,
  sources,
  onSearchSources,
  onDownloadRevision,
  onOpenPresentationView,
  initialRevisionId = null,
  initialSlideId = null,
  className,
}: PresentationEditorPageProps) {
  const [revisionId, setRevisionId] = useState<string | null>(initialRevisionId);
  const [spec, setSpec] = useState<DeckSpec | null>(null);
  const [specError, setSpecError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  // The spec as last read or saved, for the shell's save state.
  const [savedSpec, setSavedSpec] = useState<DeckSpec | null>(null);
  const binding = useEditorShellBinding();
  // Who else is on this deck, and on which slide (gateway presence on doc:<id>).
  const gateway = useGatewayOptional();
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null);
  const [deckPresence, setDeckPresence] = useState<DeckPresence>(EMPTY_DECK_PRESENCE);
  const [followingId, setFollowingId] = useState<string | null>(null);
  const [jump, setJump] = useState<{ slideId: string; key: string } | null>(null);
  // The link's slide, applied once the opened revision's spec has it.
  const pendingAnchor = useRef<string | null>(initialSlideId);
  const slidesRef = useRef<DeckSpec['slides']>([]);
  slidesRef.current = spec?.slides ?? [];
  // "Slide 3 · Delivery" for the byline card; stable, reads the current spec.
  const slideTitleOf = useCallback((slideId: string) => {
    const index = slidesRef.current.findIndex((slide) => slide.id === slideId);
    return index === -1 ? undefined : `Slide ${index + 1} · ${slidesRef.current[index]!.title || 'Untitled slide'}`;
  }, []);
  // Present inside the shell: the index to start at, or null when editing.
  const [presentingAt, setPresentingAt] = useState<number | null>(null);
  const specRef = useRef<DeckSpec | null>(spec);
  specRef.current = spec;
  // A spec the person has typed into must not be thrown away by the fetch that
  // follows a save — the saved revision IS what is on screen.
  const loadedFor = useRef<string | null>(null);
  // Each revision's spec as read, by `${documentId} ${revisionId}` (immutable).
  const specsRead = useRef<Map<string, DeckSpec | null>>(new Map());

  const active = revisions.find((candidate) => candidate.id === revisionId)
    ?? newestEditableRevision(revisions);

  // A deck with no revisions yet — "New document → Presentation → Blank".
  // There is nothing to fetch, so the editor opens on one uncited title slide
  // and Save stays off until the person says what it stands on.
  useEffect(() => {
    if (active || revisions.length > 0) return;
    if (loadedFor.current === `${documentId} blank`) return;
    loadedFor.current = `${documentId} blank`;
    setSpec(blankDeckSpec(title));
    setSpecError(null);
  }, [active, revisions.length, documentId, title]);

  useEffect(() => {
    if (!active || !idToken) return undefined;
    const key = `${documentId} ${active.id}`;
    if (loadedFor.current === key) return undefined;
    // Revisions are immutable: a tab visited before opens from memory.
    const known = specsRead.current.get(key);
    if (known !== undefined) {
      loadedFor.current = key;
      setSpec(known);
      setSavedSpec(known);
      setSpecError(known ? null : `${active.label} was rendered before specs were kept, so it cannot be reopened for editing.`);
      return undefined;
    }
    const controller = new AbortController();
    let live = true;
    void (async () => {
      try {
        const loaded = await fetchRevisionSpec(documentId, active.id, idToken, controller.signal);
        if (!live) return;
        specsRead.current.set(key, loaded);
        loadedFor.current = key;
        setSpec(loaded);
        setSavedSpec(loaded);
        setSpecError(loaded ? null : `${active.label} was rendered before specs were kept, so it cannot be reopened for editing.`);
      } catch (err) {
        if (!live || controller.signal.aborted) return;
        setSpecError(err instanceof Error ? err.message : 'The revision could not be read');
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [documentId, active, idToken]);

  useEffect(() => {
    const anchor = pendingAnchor.current;
    if (!anchor || !spec?.slides.some((slide) => slide.id === anchor)) return;
    pendingAnchor.current = null;
    setSelectedSlideId(anchor);
    setJump({ slideId: anchor, key: `anchor:${anchor}` });
  }, [spec]);

  const onWarnings = useCallback((next: string[]) => setWarnings(next), []);
  const { preview, request } = useDeckPreview(idToken, onWarnings);
  // One render per change to what the slides SHOW (see `deckRenderKey`). A
  // failed render is always retried: the Retry button re-asks with the same spec.
  const renderedKey = useRef<string | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const requestRender = useCallback((next: DeckSpec) => {
    const key = deckRenderKey(next);
    const failed = typeof previewRef.current === 'object' && 'error' in previewRef.current;
    if (key === renderedKey.current && !failed) return;
    renderedKey.current = key;
    // A failed render is asked again, not served from the cache.
    request(next, failed ? undefined : key);
  }, [request]);

  const editorRevisions = useMemo<PresentationEditorRevision[]>(
    () => revisions.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      ...(candidate.createdAt ? { createdAt: new Date(candidate.createdAt).toLocaleString() } : {}),
    })),
    [revisions],
  );

  const save = useCallback(async (next: DeckSpec) => {
    if (!idToken) throw new Error('Not signed in.');
    let saved;
    try {
      // The newest revision this page has seen: a save on top of one saved
      // since (another tab, a teammate, a /deck run) is refused, not stacked.
      saved = await saveDeckRevision(documentId, next, nextRevisionLabel(revisions), idToken, revisions.at(-1)?.id ?? null);
    } catch (err) {
      if (!(err instanceof DeckRevisionConflictError)) throw err;
      // Keep the open spec: pin the revision being edited so the reload that
      // brings the new tab in does not swap the person's edits for it.
      if (active) setRevisionId(active.id);
      reload();
      throw new Error(`${err.message} Your edits are still here — open ${err.head?.label ?? 'the newest revision'} to compare, then Save again to file yours on top of it.`);
    }
    // The saved revision is what is on screen: adopt it without re-fetching
    // the spec that was just posted.
    loadedFor.current = `${documentId} ${saved.id}`;
    setSavedSpec(next);
    setRevisionId(saved.id);
    setSpecError(null);
    reload();
    return saved;
  }, [documentId, idToken, revisions, reload, active]);

  const selectRevision = useCallback((next: string) => {
    setRevisionId(next);
    setSpecError(null);
  }, []);

  const editByHand = useCallback((next: DeckSpec) => {
    setSpec(next);
  }, []);

  // Keyed on the citations alone, so typing a title does not hand the editor a
  // new options list (and re-run its source search) on every keystroke.
  const identity = useOptionalIdentity();
  const citationKey = JSON.stringify(specSourceOptions(spec));
  const citedOptions = useMemo(
    () => JSON.parse(citationKey) as PresentationSourceOption[],
    [citationKey],
  );

  const pickerSources = useMemo(
    () => {
      const seen = new Set<string>();
      // The deck never cites itself, even if an old revision recorded it.
      // The revision's options carry the kind; the spec's carry the title.
      const kinds = new Map(revisionSourceOptions(active).flatMap((option) => (option.kind ? [[option.documentId, option.kind] as const] : [])));
      return [...citedOptions, ...revisionSourceOptions(active), ...sources]
        .filter((option) => option.documentId !== documentId
          && !seen.has(option.documentId) && seen.add(option.documentId))
        .map((option) => {
          const kind = option.kind ?? kinds.get(option.documentId);
          return kind ? { ...option, kind } : option;
        });
    },
    [citedOptions, active, sources, documentId],
  );

  // WS4: the composer dock (`footer`) drives the deck agent. Every edit is a
  // pipeline run that writes the next revision; the page only opens it. The
  // agent also holds this page's one revise-status subscription, whose
  // `generatingSlideIds` the filmstrip reads.
  const agent = useDeckAgent({
    documentId,
    idToken,
    ...(identity?.displayName ? { requestedByName: identity.displayName } : {}),
    spec,
    baseRevisionId: active?.id ?? null,
    onRevisionWritten: (written) => { reload(); setRevisionId(written); setSpecError(null); },
    sources: reviseSourceRefs(pickerSources),
    // Undo is read from the history (the head's producedBy), so it survives a remount.
    revisions,
  });

  // Following the newest revision while typing: pin the one being edited, so
  // a revision someone else writes meanwhile (NFR #15 — it now arrives live)
  // joins the tabs without replacing the edits on screen.
  const editing = !!spec && savedSpec !== spec;
  const activeId = active?.id;
  useEffect(() => {
    if (editing && revisionId === null && activeId) setRevisionId(activeId);
  }, [editing, revisionId, activeId]);

  if (!spec) {
    const unavailable = (
      <Banner
        variant={specError ? 'warning' : 'info'}
        layout="stacked"
        title={specError ? 'This revision cannot be edited' : 'Opening the deck…'}
        className={binding ? 'm-4' : className}
        data-testid="presentation-editor-unavailable"
      >
        {specError ?? 'Reading the slides this revision was rendered from.'}
      </Banner>
    );
    if (!binding) return unavailable;
    return (
      <EditorShell {...binding.shell} title={binding.shell.title || title} surface="plain" className={className}>
        {unavailable}
      </EditorShell>
    );
  }

  const followed = followingId ? deckPresence.viewers.find((viewer) => viewer.id === followingId) : undefined;
  // Following wins over a one-off jump; its key changes whenever they move.
  const selectSlideRequest = followed?.slideId
    ? { slideId: followed.slideId, key: `follow:${followed.id}:${followed.slideId}` }
    : jump;
  const presence: DeckShellPresence | undefined = deckPresence.viewers.length > 0 ? {
    participants: deckPresence.viewers,
    onParticipantClick: (id) => {
      const viewer = deckPresence.viewers.find((candidate) => candidate.id === id);
      if (viewer?.slideId) setJump({ slideId: viewer.slideId, key: `jump:${id}:${Date.now()}` });
    },
    onFollowParticipant: (id) => setFollowingId((current) => (current === id ? null : id)),
    followingParticipantId: followed ? followed.id : null,
    followBar: followed ? (
      <FollowModeBar
        followingUserId={followed.id}
        participants={deckPresence.viewers.map((viewer) => ({
          clientId: viewer.clientId, userId: viewer.id, displayName: viewer.name, color: viewer.color ?? '', mode: 'reader' as const, currentSectionId: null,
        }))}
        onStopFollow={() => setFollowingId(null)}
      />
    ) : null,
  } : undefined;

  const nextLabel = nextRevisionLabel(revisions);
  const dirty = savedSpec !== spec;
  // NFR #7: someone else has unsaved edits on this deck. Saves are
  // conditional (a clashing one is refused), so this is a heads-up, not a lock.
  const othersEditing = deckPresence.viewers.filter((viewer) => viewer.editing);
  const editingWarning = othersEditing.length > 0
    ? `${othersEditing.length === 1 ? `${othersEditing[0]!.name} is` : `${othersEditing.length} people are`} editing this deck too — `
    : deckPresence.editingElsewhere ? 'You are editing this deck in another tab too — ' : '';
  const saveState: DocumentSaveState | undefined = !savedSpec
    ? { status: 'pending', detail: `${editingWarning}Not saved yet — Save as ${nextLabel} to keep it` }
    : dirty
      ? { status: 'pending', detail: `${editingWarning}Unsaved changes — Save as ${nextLabel} to keep them` }
      : active
        ? { status: 'saved', detail: `${editingWarning}Saved as ${active.label}` }
        : undefined;

  const frame = binding
    ? (parts: PresentationEditorFrame) => (
        <PresentationShell
          binding={binding}
          fallbackTitle={title}
          parts={parts}
          saveState={saveState}
          presenting={presentingAt !== null ? {
            index: presentingAt,
            onIndexChange: setPresentingAt,
            revisions: presentingRevisions(spec, preview, dirty || !active ? 'Current edits' : active.label),
            onBack: () => setPresentingAt(null),
            ...(onDownloadRevision && active && !dirty ? { onDownload: () => onDownloadRevision(active.id) } : {}),
          } : null}
          deckTitle={title || spec.title}
          {...(deckHeadingSubtitle(title, spec.title) ? { subtitle: deckHeadingSubtitle(title, spec.title) } : {})}
          revisions={revisions}
          activeRevisionId={active?.id}
          onEditRevision={(id) => { selectRevision(id); binding.setActiveTab('editor'); }}
          {...(onDownloadRevision ? { onDownloadRevision } : {})}
          {...(presence ? { presence } : {})}
          className={className}
        />
      )
    : undefined;

  return (
    <>
    {gateway && (
      <DeckPresenceSource
        documentId={documentId}
        selectedSlideId={selectedSlideId}
        slideTitle={slideTitleOf}
        editing={dirty}
        onChange={setDeckPresence}
      />
    )}
    <PresentationEditor
      spec={spec}
      onChange={editByHand}
      preview={preview}
      // The editor calls this on every spec change and again when someone
      // presses Retry on a failed render; the 400ms debounce is inside
      // `useDeckPreview`, which is the only caller of the render route, and
      // `requestRender` drops a change that only touched speaker notes.
      onRequestPreview={requestRender}
      onSaveRevision={save}
      revisions={editorRevisions}
      activeRevisionId={active?.id ?? ''}
      onSelectRevision={selectRevision}
      {...(olderRevisions ? { olderRevisions } : {})}
      sources={pickerSources}
      {...(onSearchSources ? { onSearchSources } : {})}
      {...(onDownloadRevision && active ? { onDownload: () => onDownloadRevision(active.id) } : {})}
      {...(binding
        ? { onOpenPresentationView: (at?: { slideIndex: number }) => setPresentingAt(at?.slideIndex ?? 1) }
        : onOpenPresentationView ? { onOpenPresentationView: () => onOpenPresentationView() } : {})}
      generatingSlideIds={agent.generatingSlideIds}
      slideViewers={deckPresence.slideViewers}
      selectSlideRequest={selectSlideRequest}
      onSelectedSlideChange={(slideId) => setSelectedSlideId(slideId)}
      footer={(ctx) => (
        <PresentationComposer
          documentId={documentId}
          idToken={idToken}
          deckTitle={title || spec.title}
          spec={spec}
          agent={agent}
          {...(ctx.selectedSlide ? { selectedSlideId: ctx.selectedSlide.id } : {})}
          stageGenerated={!!ctx.selectedGeneratedSlide}
          onAgentChanged={ctx.markChanged}
          sourceOptions={pickerSources}
        />
      )}
      {...(frame ? { renderFrame: frame } : {})}
      className={binding ? undefined : className}
      data-testid="presentation-editor"
      aria-label={`Editing ${title}`}
      {...(warnings.length > 0 ? { 'data-warnings': String(warnings.length) } : {})}
    />
    </>
  );
}

// ---------------------------------------------------------------------------
// The shell around the editor
// ---------------------------------------------------------------------------

interface PresentingState {
  /** 1-based slide to show. */
  index: number;
  onIndexChange: (index: number) => void;
  revisions: PresentationRevision[];
  onBack: () => void;
  onDownload?: () => void;
}

interface PresentationShellProps {
  binding: EditorShellBinding;
  fallbackTitle: string;
  parts: PresentationEditorFrame;
  saveState: DocumentSaveState | undefined;
  presenting: PresentingState | null;
  deckTitle: string;
  /** The deck's own heading where it differs from its name — the byline says it, not a second title. */
  subtitle?: string;
  revisions: readonly PresentationRevisionView[];
  activeRevisionId: string | undefined;
  onEditRevision: (revisionId: string) => void;
  onDownloadRevision?: (revisionId: string) => void;
  /** Live presence on the deck: overrides the binding's (CRDT) participants. */
  presence?: DeckShellPresence;
  className?: string;
}

/** Who is on the deck, for the shell's byline, and the follow bar. */
export interface DeckShellPresence {
  participants: PresenceUser[];
  onParticipantClick: (id: string) => void;
  onFollowParticipant: (id: string) => void;
  followingParticipantId: string | null;
  followBar: ReactNode;
}

/**
 * `EditorShell` for a deck: the route's crumbs/title/tabs, the editor's parts
 * on the Editor tab, and the deck's answers for the other three tabs.
 */
export function PresentationShell({
  binding,
  fallbackTitle,
  parts,
  saveState,
  presenting,
  deckTitle,
  subtitle,
  revisions,
  activeRevisionId,
  onEditRevision,
  onDownloadRevision,
  presence,
  className,
}: PresentationShellProps) {
  const tab = binding.activeTab;
  const shared = {
    ...binding.shell,
    title: binding.shell.title || fallbackTitle,
    ...(subtitle ? { meta: binding.shell.meta ? <>{binding.shell.meta} · {subtitle}</> : subtitle } : {}),
    ...(presence ? {
      participants: presence.participants,
      onParticipantClick: presence.onParticipantClick,
      onFollowParticipant: presence.onFollowParticipant,
      followingParticipantId: presence.followingParticipantId,
    } : {}),
  };

  if (presenting) {
    return (
      <EditorShell
        {...shared}
        {...(saveState ? { saveState } : {})}
        headActions={(
          <Button variant="primary" size="sm" onClick={presenting.onBack} data-testid="presentation-back-to-editing">
            Back to editing
          </Button>
        )}
        surface="plain"
        className={className}
      >
        <PresentationView
          title={deckTitle}
          {...(subtitle ? { subtitle } : {})}
          revisions={presenting.revisions}
          revisionId={presenting.revisions[0]?.id ?? ''}
          onRevisionChange={() => undefined}
          slideIndex={presenting.index}
          onSlideChange={presenting.onIndexChange}
          {...(presenting.onDownload ? { onDownload: presenting.onDownload } : {})}
          notice="Presenting the deck as it is in the editor, unsaved edits included."
          autoFocus
          className="min-h-0 flex-1 p-4"
          data-testid="presentation-presenting"
        />
      </EditorShell>
    );
  }

  const onEditorTab = tab === 'editor';
  return (
    <EditorShell
      {...shared}
      {...(saveState ? { saveState } : {})}
      headActions={parts.actions}
      surface={onEditorTab ? 'workspace' : 'plain'}
      {...(onEditorTab ? { toolbar: parts.toolbar } : {})}
      {...(onEditorTab && parts.footer ? { footer: parts.footer } : {})}
      className={className}
    >
      {onEditorTab ? (presence?.followBar ? <>{presence.followBar}{parts.surface}</> : parts.surface) : tab === 'versions' ? (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4" data-testid="presentation-versions-tab">
          {revisions.length === 0 ? (
            <EmptyState
              title="No saved versions yet"
              body="Each Save writes the next version (v1, v2, …) with its .pptx. Nothing has been saved for this deck."
              actionLabel="Back to the deck"
              onAction={() => binding.setActiveTab('editor')}
            />
          ) : [...revisions].reverse().map((revision) => (
            <Card key={revision.id} data-testid="presentation-version-row">
              <CardHeader
                title={`${revision.label}${revision.id === activeRevisionId ? ' · open in the editor' : ''}`}
                meta={`${revision.slideCount} slide${revision.slideCount === 1 ? '' : 's'} · ${new Date(revision.createdAt).toLocaleString()}${revision.hasSpec === false ? ' · cannot be reopened for editing' : ''}`}
                action={(
                  <>
                    {revision.hasSpec !== false && revision.id !== activeRevisionId && (
                      <Button variant="secondary" size="sm" onClick={() => onEditRevision(revision.id)} data-testid={`presentation-version-edit-${revision.id}`}>
                        Open in the editor
                      </Button>
                    )}
                    {onDownloadRevision && (
                      <Button variant="ghost" size="sm" onClick={() => onDownloadRevision(revision.id)}>
                        Download .pptx
                      </Button>
                    )}
                  </>
                )}
              />
            </Card>
          ))}
        </div>
      ) : tab === 'comments' ? (
        <div className="p-4" data-testid="presentation-comments-tab">
          <EmptyState
            title="Comments on decks are not available yet"
            body="A deck has versions and sources but no comment threads. Comment on the page or recording it was built from, or ask the agent to change a slide."
            actionLabel="Back to the deck"
            onAction={() => binding.setActiveTab('editor')}
          />
        </div>
      ) : (
        <div className="p-4" data-testid="presentation-history-tab">
          <EmptyState
            title="What happened to this deck"
            body="Saves and agent edits are listed in the workbench's Activity tab; every saved version is on the Versions tab."
            actionLabel="Open activity"
            onAction={() => binding.openWorkbench('activity')}
          />
        </div>
      )}
    </EditorShell>
  );
}

export default PresentationEditorPage;
