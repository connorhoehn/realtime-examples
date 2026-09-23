/**
 * The presentation document type: which revision opens, what the picker
 * offers, and what "New document → Presentation" actually does.
 *
 * The order of the fixture flow is the load-bearing part. A row created before
 * the draft lands leaves an empty presentation in the explorer named after a
 * deck that was never drafted, and a revision posted before the row exists has
 * nowhere to go — so both orders are asserted, not just the happy path.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { newestEditableRevision, revisionSourceOptions, specSourceOptions } from '../PresentationEditorPage';
import { blankDeckSpec, createPresentationFrom, createPresentationRow, fixtureFrom, presentationOpenPath, presentationSourceCandidates } from '../useCreatePresentation';
import { nextEditOffer, type PresentationRevisionView } from '../presentationDocument';

afterEach(() => vi.restoreAllMocks());

function revision(id: string, overrides: Partial<PresentationRevisionView> = {}): PresentationRevisionView {
  return {
    id,
    label: id,
    createdAt: '2026-09-21T13:27:00.000Z',
    createdBy: 'dev-connor',
    slideCount: 6,
    slides: [],
    ...overrides,
  };
}

describe('newestEditableRevision', () => {
  it('takes the newest, which is the last one the server listed', () => {
    expect(newestEditableRevision([revision('v1'), revision('v2')])?.id).toBe('v2');
  });

  it('skips a revision with no spec — there is nothing to reopen', () => {
    expect(newestEditableRevision([revision('v1'), revision('v2', { hasSpec: false })])?.id).toBe('v1');
  });

  it('is undefined for a deck with no revisions at all', () => {
    expect(newestEditableRevision([])).toBeUndefined();
    expect(newestEditableRevision([revision('v1', { hasSpec: false })])).toBeUndefined();
  });
});

describe('specSourceOptions', () => {
  it("offers each id the spec cites once, with the spec's own title", () => {
    const cite = (documentId: string, title: string) => [{ documentId, title }];
    expect(specSourceOptions({
      title: 'd', theme: 'product',
      slides: [
        { id: 'a', layout: 'title', title: 'A', sources: cite('tr-1', 'Call with Connor Hoehn & Frank Davis') },
        { id: 'b', layout: 'bullets', title: 'B', sources: [...cite('doc-1', 'Release plan'), ...cite('tr-1', 'ignored second title')] },
      ],
    })).toEqual([
      { documentId: 'tr-1', title: 'Call with Connor Hoehn & Frank Davis' },
      { documentId: 'doc-1', title: 'Release plan' },
    ]);
    expect(specSourceOptions(null)).toEqual([]);
  });
});

describe('revisionSourceOptions', () => {
  it('offers what the revision cited, keeping the kind so a transcript opens as one', () => {
    expect(revisionSourceOptions(revision('v2', {
      sources: [
        { documentId: 'doc-release-plan', title: 'Release plan', kind: 'document' },
        { documentId: 'rec-1', title: 'Planning sync', kind: 'transcript' },
      ],
    }))).toEqual([
      { documentId: 'doc-release-plan', title: 'Release plan', kind: 'document' },
      { documentId: 'rec-1', title: 'Planning sync', kind: 'transcript' },
    ]);
  });

  it('offers nothing for a revision that declared nothing', () => {
    expect(revisionSourceOptions(revision('v1'))).toEqual([]);
    expect(revisionSourceOptions(undefined)).toEqual([]);
  });
});

describe('blankDeckSpec', () => {
  it('is one uncited title slide — Save stays off until it cites something', () => {
    expect(blankDeckSpec('Q4 plan')).toEqual({
      title: 'Q4 plan',
      slides: [{ id: 's1', layout: 'title', title: 'Q4 plan', sources: [] }],
    });
  });
});

describe('fixtureFrom', () => {
  it('maps the modal’s three origins onto the generator’s two ids', () => {
    expect(fixtureFrom({ from: 'transcript', sourceId: 'rec-1', title: 'x' }, 'dev-connor'))
      .toEqual({ recordingId: 'rec-1', personId: 'dev-connor' });
    expect(fixtureFrom({ from: 'document', sourceId: 'doc-1', title: 'x' }))
      .toEqual({ documentId: 'doc-1' });
    expect(fixtureFrom({ from: 'blank', title: 'x' })).toBeNull();
    expect(fixtureFrom({ from: 'transcript', title: 'x' })).toBeNull();
  });
});

describe('createPresentationRow', () => {
  it('files the deck as a presentation and does NOT let the domain open it', async () => {
    const createDocument = vi.fn((meta) => {
      meta.onCreated?.({
        id: 'new-1', title: meta.title, type: meta.type, status: 'active',
        createdBy: 'dev-connor', createdAt: 'now', updatedAt: 'now', icon: meta.icon ?? '',
      });
    });
    await expect(createPresentationRow({ createDocument }, 'Sprint review')).resolves.toMatchObject({ id: 'new-1' });
    expect(createDocument.mock.calls[0]![0]).toMatchObject({
      title: 'Sprint review', type: 'presentation', shape: 'presentation', icon: '📊', open: false,
    });
  });

  it('rejects rather than hanging when the gateway never reports the document', async () => {
    await expect(createPresentationRow({ createDocument: vi.fn(), timeoutMs: 5 }, 'Nowhere'))
      .rejects.toThrow(/was not created in time/);
  });
});

describe('createPresentationFrom', () => {
  const run = (deps: Parameters<typeof createPresentationFrom>[0]) =>
    (request: Parameters<typeof createPresentationFrom>[1]) => createPresentationFrom(deps, request);

  const createDocument = () => vi.fn((meta: { title: string; onCreated?: (doc: unknown) => void; icon?: string }) => {
    meta.onCreated?.({
      id: 'new-1', title: meta.title, type: 'presentation', status: 'active',
      createdBy: 'dev-connor', createdAt: 'now', updatedAt: 'now', icon: meta.icon ?? '',
    });
  });

  it('drafts FIRST, then creates the row, then files v1, then opens', async () => {
    const order: string[] = [];
    const create = vi.fn((meta: { title: string; onCreated?: (doc: unknown) => void }) => {
      order.push('row');
      meta.onCreated?.({ id: 'new-1', title: meta.title, type: 'presentation', status: 'active', createdBy: 'c', createdAt: 'n', updatedAt: 'n', icon: '' });
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/deck/fixture')) {
        order.push('fixture');
        return new Response(JSON.stringify({ spec: { title: 'S', slides: [] }, source: 'model' }), { status: 200 });
      }
      order.push('revision');
      return new Response(JSON.stringify({ revision: { id: 'v1', label: 'v1' } }), { status: 201 });
    });
    const opened: string[] = [];
    await run({
      idToken: 'tok', personId: 'dev-connor', createDocument: create,
      onOpen: (doc) => opened.push(doc.id),
    })({ from: 'transcript', sourceId: 'rec-1', title: 'Sprint review' });

    expect(order).toEqual(['fixture', 'row', 'revision']);
    expect(opened).toEqual(['new-1']);
  });

  it('says so when the model did not write the draft, rather than passing it off as one', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (
      String(input).endsWith('/api/deck/fixture')
        ? new Response(JSON.stringify({ spec: { title: 'S', slides: [] }, source: 'fixture', reason: 'claude is not authenticated' }), { status: 200 })
        : new Response(JSON.stringify({ revision: { id: 'v1', label: 'v1' } }), { status: 201 })
    ));
    const notices: Array<[string, string]> = [];
    await run({
      idToken: 'tok', createDocument: createDocument(),
      onOpen: () => {},
      notify: (message, tone) => notices.push([message, tone]),
    })({ from: 'document', sourceId: 'doc-1', title: 'Sprint review' });

    expect(notices[0]![1]).toBe('info');
    expect(notices[0]![0]).toContain('claude is not authenticated');
  });

  it('creates NO row when the draft fails, and reports the server’s own words', async () => {
    const create = createDocument();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'from.documentId is invalid' }), { status: 400 }),
    );
    const notices: Array<[string, string]> = [];
    await run({
      idToken: 'tok', createDocument: create, onOpen: () => {},
      notify: (message, tone) => notices.push([message, tone]),
    })({ from: 'document', sourceId: 'doc-1', title: 'x' });

    expect(create).not.toHaveBeenCalled();
    expect(notices[0]).toEqual(['from.documentId is invalid', 'error']);
  });

  it('blank skips the generator entirely and opens the row it just made', async () => {
    const create = createDocument();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const opened: string[] = [];
    await run({ idToken: 'tok', createDocument: create, onOpen: (doc) => opened.push(doc.id) })({ from: 'blank', title: 'Q4 plan' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(create.mock.calls[0]![0]).toMatchObject({ title: 'Q4 plan' });
    expect(opened).toEqual(['new-1']);
  });
});

describe('presentationSourceCandidates', () => {
  const doc = (id: string, title: string, type: string, updatedAt: string) =>
    ({ id, title, type, updatedAt, createdAt: updatedAt, createdBy: 'dev-connor' }) as unknown as Parameters<typeof presentationSourceCandidates>[0][number];

  it('never offers the deck being edited, nor any other presentation', () => {
    const documents = [
      doc('deck-1', 'Sprint review deck', 'presentation', '2026-09-22T10:00:00Z'),
      doc('deck-2', 'Another deck', 'presentation', '2026-09-22T09:00:00Z'),
      doc('plan', 'Release plan', 'custom', '2026-09-22T08:00:00Z'),
    ];
    const out = presentationSourceCandidates(documents, [{ id: 'rec-1', title: 'Call with Frank' }], '', 'deck-1');
    expect(out.map((o) => o.documentId)).toEqual(['plan', 'rec-1']);
    expect(out.map((o) => o.kind)).toEqual(['document', 'transcript']);
  });

  it('filters decks out before the cap, so real candidates still fill it', () => {
    const decks = Array.from({ length: 10 }, (_, i) => doc(`deck-${i}`, `Deck ${i}`, 'presentation', `2026-09-22T1${i % 10}:00:00Z`));
    const out = presentationSourceCandidates([...decks, doc('plan', 'Release plan', 'custom', '2026-09-01T00:00:00Z')], [], '', 'deck-0');
    expect(out.map((o) => o.documentId)).toEqual(['plan']);
  });

  it('matches the query against documents and recordings alike', () => {
    const out = presentationSourceCandidates(
      [doc('plan', 'Release plan', 'custom', '2026-09-22T08:00:00Z'), doc('notes', 'Notes', 'custom', '2026-09-22T08:00:00Z')],
      [{ id: 'rec-1', title: 'Release call' }, { id: 'rec-2', title: 'Standup' }],
      'release',
    );
    expect(out.map((o) => o.documentId)).toEqual(['plan', 'rec-1']);
  });
});

describe('presentationOpenPath', () => {
  it('carries the ?as= dev identity onto the new deck', () => {
    expect(presentationOpenPath('abc', '?as=connor')).toBe('/documents/abc?type=presentation&as=connor');
  });

  it('adds nothing when the tab has no ?as=, and drops unrelated params', () => {
    expect(presentationOpenPath('a b', '?new=1')).toBe('/documents/a%20b?type=presentation');
    expect(presentationOpenPath('abc')).toBe('/documents/abc?type=presentation');
  });
});

describe('nextEditOffer', () => {
  // The documents list empties on every gateway reconnect. Dropping the offer
  // then unmounted the editor and threw away an unsaved agent edit and its
  // Undo (seen live on audit-deck-2115 during a platform restart).
  it('keeps the offer while the list does not name the document', () => {
    const owned = nextEditOffer({ canEdit: false }, 'deck-1', true);
    expect(owned).toEqual({ documentId: 'deck-1', canEdit: true });
    const reconnecting = nextEditOffer(owned, 'deck-1', undefined);
    expect(reconnecting).toBe(owned);
    expect(nextEditOffer(reconnecting, 'deck-1', true)).toBe(owned);
  });

  it('follows the list when it names the document, and starts over for another', () => {
    const owned = nextEditOffer({ canEdit: false }, 'deck-1', true);
    expect(nextEditOffer(owned, 'deck-1', false).canEdit).toBe(false);
    expect(nextEditOffer(owned, 'deck-2', undefined)).toEqual({ documentId: 'deck-2', canEdit: false });
  });
});
