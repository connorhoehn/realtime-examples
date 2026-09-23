// The three run detail cards, in each of the states a step can be in.
//
// The fixtures below are not written by hand: they are the verbatim outputs of
// run 4ff03bd4 of `chat-agent-loop` on the local stack, trimmed only of fields
// no card reads. Inventing plausible-looking outputs is how a card ends up
// rendering a field the server does not emit and nobody notices until it is
// live — `pptxSizeBytes`, for one, is spelled `pptxBytes` in the design brief.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import DeckOutputCard from '../DeckOutputCard';
import { releaseHeldSlidePreviews } from '../../../doc-editor/presentationDocument';
import MeetingOutputCard from '../MeetingOutputCard';
import AgendaOutputCard from '../AgendaOutputCard';
import { classifyStepOutput } from '../../utils/classifyStepOutput';
import { asAgendaOutput, asDeckOutput, asMeetingOutput } from '../../utils/agentLoopOutputs';
import type { AgendaStepOutput, DeckStepOutput, MeetingStepOutput } from '../../../../types/pipeline';

const DECK: DeckStepOutput = {
  documentId: 'fc5006ee-2061-4afa-a072-06f5a2490570',
  revisionId: 'v1',
  slideCount: 4,
  previewHandles: [
    'fc5006ee-2061-4afa-a072-06f5a2490570.v1.title',
    'fc5006ee-2061-4afa-a072-06f5a2490570.v1.what-this-is',
    'fc5006ee-2061-4afa-a072-06f5a2490570.v1.end',
    'fc5006ee-2061-4afa-a072-06f5a2490570.v1.sources',
  ],
  title: 'Create presentation deck',
  pptxSizeBytes: 71924,
  slides: [
    { id: 'title', index: 1, title: 'Fixture deck', previewHandle: 'fc5006ee.v1.title' },
    { id: 'what-this-is', index: 2, title: 'What this is', previewHandle: 'fc5006ee.v1.what-this-is' },
    { id: 'end', index: 3, title: 'End of fixture', previewHandle: 'fc5006ee.v1.end' },
    { id: 'sources', index: 4, title: 'Sources', previewHandle: 'fc5006ee.v1.sources' },
  ],
  citesDisplacedDocument: false,
  displacedDocument: {
    documentId: 'a3d00891-1076-4e07-a31a-802dce825645',
    title: 'Fixture agenda',
    type: 'page',
  },
  notices: ['Fixture agenda is a page, not a presentation, so the deck was filed as a new presentation instead.'],
  artifacts: [{
    artifactId: 'fc5006ee-2061-4afa-a072-06f5a2490570',
    kind: 'presentation',
    revisionId: 'v1',
    slideCount: 4,
    title: 'Create presentation deck',
    sources: [{ documentId: 'deck-fixture', title: 'Deck fixture', kind: 'document' }],
  }],
  result: { kind: 'document', documentId: 'fc5006ee-2061-4afa-a072-06f5a2490570' },
};

const MEETING: MeetingStepOutput = {
  meetingId: '01M33YCY1BHCATZ05GAGW57FG2',
  slug: 'schedule-platform-team-meeting-200000',
  title: 'Schedule platform team meeting',
  attendees: [],
  attendeeCount: 0,
  startsAt: '2026-09-23T06:00:00.000Z',
  durationMinutes: 30,
  timeSource: 'proposed',
  calendar: 'none',
  notices: ['No team or person named "platform" in the directory, so nobody was added.'],
  createdByRunId: '747d2ef1',
  artifacts: [{
    artifactId: '01M33YCY1BHCATZ05GAGW57FG2',
    kind: 'meeting',
    title: 'Schedule platform team meeting',
    startsAt: '2026-09-23T06:00:00.000Z',
    durationMinutes: 30,
  }],
  result: { kind: 'room', roomId: '01M33YCY1BHCATZ05GAGW57FG2', slug: 'schedule-platform-team-meeting-200000' },
};

const AGENDA: AgendaStepOutput = {
  documentId: 'a3d00891-1076-4e07-a31a-802dce825645',
  title: 'Fixture agenda',
  itemCount: 3,
  owners: [],
  written: 'document',
  applied: 6,
  agendaDocument: { documentId: 'a3d00891-1076-4e07-a31a-802dce825645', title: 'Fixture agenda' },
  artifacts: [{ artifactId: 'a3d00891-1076-4e07-a31a-802dce825645', kind: 'page', title: 'Fixture agenda' }],
  result: { kind: 'document', documentId: 'a3d00891-1076-4e07-a31a-802dce825645' },
};

// The slide route answers SVG behind a bearer; the card holds each as an
// object URL. jsdom has neither, so both are stubbed at the boundary the card
// actually crosses.
const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:slide');
  globalThis.URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  releaseHeldSlidePreviews();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockSlides(ok: boolean) {
  globalThis.fetch = vi.fn(async () => ({
    ok,
    status: ok ? 200 : 404,
    // Every slide of the revision in one answer (NFR #6).
    json: async () => ({ slides: DECK.slides.map((slide) => ({ id: slide.id, svg: '<svg/>' })) }),
  })) as unknown as typeof fetch;
}

describe('classifyStepOutput tells the three apart', () => {
  it('does not confuse a deck with an agenda — both carry documentId and title', () => {
    expect(classifyStepOutput(DECK as unknown as Record<string, unknown>)).toBe('deck');
    expect(classifyStepOutput(AGENDA as unknown as Record<string, unknown>)).toBe('agenda');
    expect(classifyStepOutput(MEETING as unknown as Record<string, unknown>)).toBe('meeting');
  });

  it('refuses shapes that are missing the load-bearing field', () => {
    expect(asDeckOutput({ documentId: 'd', revisionId: 'v1' })).toBeNull();
    expect(asAgendaOutput({ documentId: 'd', itemCount: 3, written: 'maybe' })).toBeNull();
    expect(asMeetingOutput({ meetingId: 'm', title: 't' })).toBeNull();
  });
});

describe('DeckOutputCard', () => {
  it('renders the revision, the slide count and the .pptx size when ready', async () => {
    mockSlides(true);
    render(<DeckOutputCard output={DECK} state="completed" idToken="tok" />);
    expect(screen.getByTestId('deck-output-card-revision').textContent).toBe('v1');
    expect(screen.getByText('4 slides')).toBeTruthy();
    expect(screen.getByText('70 KB')).toBeTruthy();
  });

  it('reads every slide in one request, with the bearer, at the revision route', async () => {
    mockSlides(true);
    render(<DeckOutputCard output={DECK} state="completed" idToken="tok" />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    const [url, init] = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toMatch(/\/revisions\/v1\/slides$/);
    expect((init as RequestInit).headers).toMatchObject({ authorization: 'Bearer tok' });
  });

  it('reports unreadable previews and keeps the .pptx offer', async () => {
    mockSlides(false);
    render(<DeckOutputCard output={DECK} state="completed" idToken="tok" />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByText(/4 of 4 slide previews could not be read/)).toBeTruthy());
    expect(screen.getByText(/download is unaffected/)).toBeTruthy();
  });

  it('says which document it did not revise', () => {
    mockSlides(true);
    render(<DeckOutputCard output={DECK} state="completed" idToken="tok" />);
    expect(screen.getByTestId('deck-output-card-displaced').textContent).toContain('Fixture agenda');
  });

  it('says the displacement once — the handler\'s notice repeating it is dropped, other notices stay', () => {
    mockSlides(true);
    render(<DeckOutputCard output={{ ...DECK, notices: [...(DECK.notices ?? []), 'The model was unavailable.'] }} state="completed" idToken="tok" />);
    const notices = screen.queryAllByTestId('deck-output-card-notice').map((node) => node.textContent);
    expect(notices).toEqual(['The model was unavailable.']);
    expect(screen.getAllByText(/Fixture agenda/)).toHaveLength(1);
  });

  it('offers no Open button when the caller wires no handler', () => {
    mockSlides(true);
    render(<DeckOutputCard output={DECK} state="completed" idToken="tok" />);
    expect(screen.queryByTestId('deck-output-card-open')).toBeNull();
  });

  it('is a skeleton while running, not an empty state', () => {
    render(<DeckOutputCard output={null} state="running" idToken="tok" />);
    expect(screen.getByTestId('deck-output-card-pending')).toBeTruthy();
    expect(screen.getByText('Rendering deck…')).toBeTruthy();
  });

  it('shows the step error verbatim when it failed', () => {
    render(
      <DeckOutputCard
        output={null}
        state="failed"
        error="deck: a slide cites no source"
        idToken="tok"
      />,
    );
    expect(screen.getByText('deck: a slide cites no source')).toBeTruthy();
  });
});

describe('MeetingOutputCard', () => {
  it('says the time is proposed and no calendar was booked', () => {
    render(<MeetingOutputCard output={MEETING} state="completed" />);
    expect(screen.getByTestId('meeting-output-card-calendar').textContent).toBe('No calendar');
    expect(screen.getByTestId('meeting-output-card-time-source').textContent).toBe('Time proposed');
  });

  it('renders the start in the viewer timezone, not as a raw ISO string', () => {
    render(<MeetingOutputCard output={MEETING} state="completed" />);
    const shown = screen.getByTestId('meeting-output-card-starts-at').textContent ?? '';
    expect(shown).not.toContain('2026-09-23T06:00:00.000Z');
    expect(shown).toMatch(/\d/);
  });

  it('treats zero attendees as an answer and shows the notice', () => {
    render(<MeetingOutputCard output={MEETING} state="completed" />);
    expect(screen.getByTestId('meeting-output-card-attendees-none')).toBeTruthy();
    // The handler's own sentence, not a paraphrase — and asserted on the
    // notice specifically, since the placeholder above says something similar.
    expect(screen.getByTestId('meeting-output-card-notice').textContent)
      .toContain('No team or person named "platform"');
  });

  it('shows a roster when there is one', () => {
    render(
      <MeetingOutputCard
        output={{ ...MEETING, attendees: ['dev-connor', 'dev-frank'], attendeeCount: 2 }}
        state="completed"
      />,
    );
    expect(screen.getByTestId('meeting-output-card-attendees').textContent).toContain('2 attendees');
  });

  it('is pending before it runs and shows the error when it fails', () => {
    const { unmount } = render(<MeetingOutputCard output={null} state="pending" />);
    expect(screen.getByTestId('meeting-output-card-pending')).toBeTruthy();
    unmount();
    render(<MeetingOutputCard output={null} state="failed" error="meeting: no organization" />);
    expect(screen.getByText('meeting: no organization')).toBeTruthy();
  });
});

describe('AgendaOutputCard', () => {
  it('shows the title, the count and that the page was written', () => {
    render(<AgendaOutputCard output={AGENDA} state="completed" />);
    expect(screen.getByTestId('agenda-output-card-title').textContent).toBe('Fixture agenda');
    expect(screen.getByText('3 items')).toBeTruthy();
    expect(screen.getByTestId('agenda-output-card-written').textContent).toBe('Page written');
  });

  it('warns when the row exists but the page is empty', () => {
    render(<AgendaOutputCard output={{ ...AGENDA, written: 'row-only', applied: 0 }} state="completed" />);
    expect(screen.getByTestId('agenda-output-card-written').textContent).toContain('page is empty');
  });

  it('excerpts the items it was given and counts the rest', () => {
    render(
      <AgendaOutputCard
        output={{ ...AGENDA, itemCount: 5 }}
        state="completed"
        items={[{ text: 'One' }, { text: 'Two' }, { text: 'Three' }, { text: 'Four' }]}
      />,
    );
    const excerpt = screen.getByTestId('agenda-output-card-excerpt').textContent ?? '';
    expect(excerpt).toContain('One');
    expect(excerpt).toContain('Three');
    expect(excerpt).not.toContain('Four');
    expect(excerpt).toContain('2 more');
  });

  it('says where the wording lives rather than guessing when it has no items', () => {
    render(<AgendaOutputCard output={AGENDA} state="completed" />);
    expect(screen.getByTestId('agenda-output-card-no-excerpt').textContent).toContain('lives on the page');
  });

  it('is pending before it runs and shows the error when it fails', () => {
    const { unmount } = render(<AgendaOutputCard output={null} state="pending" />);
    expect(screen.getByTestId('agenda-output-card-pending')).toBeTruthy();
    unmount();
    render(<AgendaOutputCard output={null} state="failed" error="agenda: no drafted agenda found" />);
    expect(screen.getByText('agenda: no drafted agenda found')).toBeTruthy();
  });
});
