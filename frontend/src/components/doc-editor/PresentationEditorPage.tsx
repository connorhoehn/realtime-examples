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
// ## A revision without a spec
//
// Revisions written before specs were kept answer 404 on `/spec`. That is not
// an error to retry — there is nothing to reopen — so the page says so and
// offers the read-only view instead of reconstructing a spec from the
// revision's pictures, which would be a different deck wearing the same label.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@connorhoehn/ui-components';
import {
  PresentationEditor,
  nextRevisionLabel,
  type DeckSpec,
  type PresentationEditorRevision,
  type PresentationInstructContext,
  type PresentationInstructResult,
  type PresentationSourceOption,
} from '@connorhoehn/ui-components/doc-editor';
import { DeckRevisionConflictError, fetchRevisionSpec, reviseDeck, reviseSourceRefs, saveDeckRevision, useDeckPreview } from './deckApi';
import { blankDeckSpec } from './useCreatePresentation';
import type { PresentationRevisionView } from './presentationDocument';

export interface PresentationEditorPageProps {
  documentId: string;
  idToken: string | null;
  title: string;
  revisions: readonly PresentationRevisionView[];
  /** Re-reads the revision list after a save, so the new tab appears. */
  reload: () => void;
  /** The deck's own inputs, offered before anything is typed. */
  sources: readonly PresentationSourceOption[];
  onSearchSources?: (query: string) => PresentationSourceOption[] | Promise<PresentationSourceOption[]>;
  /** The `.pptx` for ONE revision — the one being edited, not the newest. */
  onDownloadRevision?: (revisionId: string) => void;
  onOpenPresentationView?: () => void;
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

export function PresentationEditorPage({
  documentId,
  idToken,
  title,
  revisions,
  reload,
  sources,
  onSearchSources,
  onDownloadRevision,
  onOpenPresentationView,
  className,
}: PresentationEditorPageProps) {
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [spec, setSpec] = useState<DeckSpec | null>(null);
  const [specError, setSpecError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  // The spec from before the agent's last edit — one step of Undo.
  const [undoSpec, setUndoSpec] = useState<DeckSpec | null>(null);
  const specRef = useRef<DeckSpec | null>(spec);
  specRef.current = spec;
  // A spec the person has typed into must not be thrown away by the fetch that
  // follows a save — the saved revision IS what is on screen.
  const loadedFor = useRef<string | null>(null);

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
    const controller = new AbortController();
    let live = true;
    void (async () => {
      try {
        const loaded = await fetchRevisionSpec(documentId, active.id, idToken, controller.signal);
        if (!live) return;
        loadedFor.current = key;
        setSpec(loaded);
        setSpecError(loaded ? null : `${active.label} was rendered before specs were kept, so it cannot be reopened for editing.`);
      } catch (err) {
        if (!live || controller.signal.aborted) return;
        setSpecError(err instanceof Error ? err.message : 'The revision could not be read');
      }
    })();
    return () => { live = false; controller.abort(); };
  }, [documentId, active, idToken]);

  const onWarnings = useCallback((next: string[]) => setWarnings(next), []);
  const { preview, request } = useDeckPreview(idToken, onWarnings);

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
    setRevisionId(saved.id);
    setSpecError(null);
    reload();
    return saved;
  }, [documentId, idToken, revisions, reload, active]);

  const selectRevision = useCallback((next: string) => {
    setRevisionId(next);
    setSpecError(null);
    setUndoSpec(null);
  }, []);

  // A hand edit makes the agent's snapshot stale: undoing it now would also
  // discard what the person just typed.
  const editByHand = useCallback((next: DeckSpec) => {
    setSpec(next);
    setUndoSpec(null);
  }, []);

  // Keyed on the citations alone, so typing a title does not hand the editor a
  // new options list (and re-run its source search) on every keystroke.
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

  const instruct = useCallback(async (
    instruction: string,
    ctx: PresentationInstructContext,
  ): Promise<PresentationInstructResult> => {
    if (!idToken) throw new Error('Not signed in.');
    const current = specRef.current;
    if (!current) throw new Error('The deck is still opening.');
    const result = await reviseDeck(current, instruction, {
      ...(ctx.slideId ? { slideId: ctx.slideId } : {}),
      sources: reviseSourceRefs(pickerSources),
    }, idToken);
    setUndoSpec(current);
    setSpec(result.spec);
    const said = result.warnings.length ? `${result.summary} ${result.warnings.join(' ')}` : result.summary;
    return { summary: said, changedSlideIds: result.changedSlideIds };
  }, [idToken, pickerSources]);

  const undoInstruct = useCallback(() => {
    if (!undoSpec) return;
    setSpec(undoSpec);
    setUndoSpec(null);
  }, [undoSpec]);

  if (!spec) {
    return (
      <Banner
        variant={specError ? 'warning' : 'info'}
        layout="stacked"
        title={specError ? 'This revision cannot be edited' : 'Opening the deck…'}
        className={className}
        data-testid="presentation-editor-unavailable"
      >
        {specError ?? 'Reading the slides this revision was rendered from.'}
      </Banner>
    );
  }

  return (
    <PresentationEditor
      spec={spec}
      onChange={editByHand}
      preview={preview}
      // The editor calls this on every spec change and again when someone
      // presses Retry on a failed render; the 400ms debounce is inside
      // `useDeckPreview`, which is the only caller of the render route.
      onRequestPreview={request}
      onSaveRevision={save}
      revisions={editorRevisions}
      activeRevisionId={active?.id ?? ''}
      onSelectRevision={selectRevision}
      sources={pickerSources}
      {...(onSearchSources ? { onSearchSources } : {})}
      {...(onDownloadRevision && active ? { onDownload: () => onDownloadRevision(active.id) } : {})}
      {...(onOpenPresentationView ? { onOpenPresentationView } : {})}
      onInstruct={instruct}
      instructHints={DECK_INSTRUCT_HINTS}
      {...(undoSpec ? { onUndoInstruct: undoInstruct } : {})}
      className={className}
      data-testid="presentation-editor"
      aria-label={`Editing ${title}`}
      {...(warnings.length > 0 ? { 'data-warnings': String(warnings.length) } : {})}
    />
  );
}

export default PresentationEditorPage;
