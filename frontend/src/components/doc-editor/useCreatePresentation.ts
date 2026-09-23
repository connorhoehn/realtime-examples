// frontend/src/components/doc-editor/useCreatePresentation.ts
//
// "New document → Presentation", from the modal's answer to an open editor.
//
// Three starting points, one path:
//
//   Blank                 create the row; the editor opens on an empty spec.
//   From a transcript     POST /api/deck/fixture { from: { recordingId } }
//   From a project doc    POST /api/deck/fixture { from: { documentId } }
//
// The two derived ones then create the row and file the drafted spec as `v1`
// through `POST /api/documents/:id/revisions`, so what opens is a real deck
// with real slides rather than a blank the person has to fill twice.
//
// ## Why the row is created FIRST, and only after the draft lands
//
// The fixture call can fail — no material, the model unavailable — and a row
// created before it would leave an empty presentation in the explorer named
// after a deck that was never drafted. So the draft is asked for first and the
// row is created only once there is something to put in it. Blank skips the
// draft and creates the row immediately, which is the whole meaning of blank.
//
// ## When the model did not write it
//
// `POST /api/deck/fixture` answers `source: 'fixture'` with a `reason` when it
// fell back. That is surfaced, never swallowed: a deck assembled from headings
// because the planner was unavailable is a different artifact from one the
// model wrote, and the person about to present it should know which they have.

import { useCallback } from 'react';
import { carryDevIdentity } from '../../utils/devIdentityLink';
import type { DeckSpec, NewDocumentModalProps, PresentationSourceOption } from '@connorhoehn/ui-components/doc-editor';
import type { CreateDocumentMeta, DocumentInfo } from '../../hooks/useDocuments';
import { fetchDeckFixture, saveDeckRevision } from './deckApi';

/**
 * What "New document → Presentation" hands back.
 *
 * Reached through the modal's own prop type: 2.345.0 declares
 * `NewPresentationFixtureRequest` but does not export it from the
 * `doc-editor` barrel, and re-declaring it here would drift.
 */
export type NewPresentationFixtureRequest = Parameters<NonNullable<NewDocumentModalProps['onCreateFromFixture']>>[0];

/** The icon a presentation row wears in the explorer. */
export const PRESENTATION_ICON = '📊';

/** The document type a deck is filed as. Matches the platform's own word. */
export const PRESENTATION_TYPE = 'presentation';

/**
 * What a deck may cite, for the editor's source picker.
 *
 * Sources are what `POST /api/deck/fixture` drafts FROM: a document's body
 * text or a recording's transcript. A presentation has neither — it is a
 * `DeckSpec` with no CRDT body, so the fixture reads it as empty — and the
 * deck being edited citing itself is circular. So presentations (this one
 * included, and whatever its row says) are left out here, before the cap,
 * so eight real candidates still come back when decks crowd the top of the list.
 */
export function presentationSourceCandidates(
  documents: readonly DocumentInfo[],
  recordings: ReadonlyArray<{ id: string; title: string }>,
  query: string,
  currentDocumentId?: string,
  limit = 8,
): PresentationSourceOption[] {
  const needle = query.trim().toLowerCase();
  const documentSources = [...documents]
    .filter((doc) => doc.id !== currentDocumentId && doc.type !== PRESENTATION_TYPE)
    .filter((doc) => !needle || (doc.title ?? '').toLowerCase().includes(needle))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    .slice(0, limit)
    .map((doc) => ({ documentId: doc.id, title: doc.title || 'Untitled', kind: 'document' as const }));
  const recordingSources = recordings
    .filter((r) => r.id !== currentDocumentId && (!needle || r.title.toLowerCase().includes(needle)))
    .map((r) => ({ documentId: r.id, title: r.title, kind: 'transcript' as const }));
  return [...documentSources, ...recordingSources];
}

/**
 * Where a just-created presentation opens.
 *
 * Carries the tab's `?as=` dev-identity override the way work-graph
 * drilldowns and run cards do (`carryDevIdentity`, the one shared helper):
 * identity is per-tab sessionStorage, so the session survives without it, but
 * the URL is what a reload, a copied link or a new tab reads.
 */
export function presentationOpenPath(documentId: string, currentSearch = ''): string {
  const params = new URLSearchParams({ type: PRESENTATION_TYPE });
  return carryDevIdentity(`/documents/${encodeURIComponent(documentId)}?${params.toString()}`, currentSearch);
}

export interface CreatePresentationDeps {
  idToken: string | null;
  /** The person the fixture is drafted for; scopes what material it may read. */
  personId?: string;
  createDocument: (meta: CreateDocumentMeta) => void;
  /** Opens the new deck. Called once the row (and its v1, when there is one) exists. */
  onOpen: (doc: DocumentInfo) => void;
  /** Says what happened — including that the model did not write the draft. */
  notify?: (message: string, tone: 'info' | 'error') => void;
  /** How long to wait for the gateway to report the document it was asked to create. */
  timeoutMs?: number;
}

/** Resolves with the created document, or rejects when the gateway never reports it. */
export function createPresentationRow(
  deps: Pick<CreatePresentationDeps, 'createDocument' | 'timeoutMs'>,
  title: string,
  description?: string,
): Promise<DocumentInfo> {
  const timeoutMs = deps.timeoutMs ?? 15_000;
  return new Promise<DocumentInfo>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`The presentation "${title}" was not created in time`));
    }, timeoutMs);
    deps.createDocument({
      title,
      type: PRESENTATION_TYPE,
      icon: PRESENTATION_ICON,
      shape: 'presentation',
      ...(description ? { description } : {}),
      // This hook opens it once its v1 exists; the domain's own navigation
      // would arrive at an empty deck.
      open: false,
      onCreated: (doc) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(doc);
      },
    });
  });
}

/** What `from` and `sourceId` mean to `POST /api/deck/fixture`. */
export function fixtureFrom(
  request: NewPresentationFixtureRequest,
  personId?: string,
): { recordingId?: string; documentId?: string; personId?: string } | null {
  if (!request.sourceId) return null;
  if (request.from === 'transcript') return { recordingId: request.sourceId, ...(personId ? { personId } : {}) };
  if (request.from === 'document') return { documentId: request.sourceId, ...(personId ? { personId } : {}) };
  return null;
}

/**
 * The starting deck for "Blank".
 *
 * One title slide and nothing else. It cites nothing, which the editor shows
 * and which keeps Save off until the person says where the deck's claims come
 * from — the generator's rule, surfaced at the moment it starts to matter
 * rather than at the moment it refuses.
 */
export function blankDeckSpec(title: string): DeckSpec {
  return {
    title,
    slides: [{ id: 's1', layout: 'title', title, sources: [] }],
  };
}

/**
 * The whole flow, as a plain function: draft, create the row, file v1, open.
 *
 * A function rather than only a hook because the ORDER is the contract, and an
 * order is worth asserting without a React runtime around it.
 */
export async function createPresentationFrom(
  deps: CreatePresentationDeps,
  request: NewPresentationFixtureRequest,
): Promise<void> {
  const { idToken, personId, createDocument, onOpen, notify, timeoutMs } = deps;
  const title = request.title.trim() || 'Presentation';
  const rowDeps = { createDocument, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
  try {
    if (request.from === 'blank' || !request.sourceId) {
      onOpen(await createPresentationRow(rowDeps, title, request.description));
      return;
    }
    if (!idToken) throw new Error('Not signed in.');
    const from = fixtureFrom(request, personId);
    if (!from) throw new Error('Pick a transcript or a document to build the deck from');

    const draft = await fetchDeckFixture(from, title, idToken);
    const doc = await createPresentationRow(rowDeps, title, request.description);
    await saveDeckRevision(doc.id, draft.spec, 'v1', idToken);
    if (draft.source === 'fixture') {
      notify?.(
        `The slides were assembled from the source's own structure, not written by the model${draft.reason ? `: ${draft.reason}` : ''}.`,
        'info',
      );
    }
    onOpen(doc);
  } catch (err) {
    notify?.(err instanceof Error ? err.message : 'The presentation could not be created', 'error');
  }
}

export function useCreatePresentation(deps: CreatePresentationDeps) {
  const { idToken, personId, createDocument, onOpen, notify, timeoutMs } = deps;
  return useCallback(
    (request: NewPresentationFixtureRequest) => createPresentationFrom(
      { idToken, personId, createDocument, onOpen, ...(notify ? { notify } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
      request,
    ),
    [idToken, personId, createDocument, onOpen, notify, timeoutMs],
  );
}

export default useCreatePresentation;
