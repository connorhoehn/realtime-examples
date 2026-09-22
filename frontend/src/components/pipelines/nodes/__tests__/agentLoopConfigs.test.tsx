// Round-trips for the three agent-loop config panels, plus the registry rows
// that decide whether they are ever reached.
//
// The registry assertions are not ceremony: the failure this whole change
// fixes was a registry miss, not a rendering bug. `deck` was a legal kind the
// server ran happily and `nodeTypes` had no row for, so `rfTypeFor` mapped it
// onto ServerStepNode and every panel below was unreachable. A test that only
// rendered the panels would have passed against exactly that bug.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import DeckConfig from '../deck/DeckConfig';
import MeetingConfig from '../meeting/MeetingConfig';
import AgendaConfig from '../agenda/AgendaConfig';
import { nodeTypes } from '../index';
import { TYPE_META, metaFor, isServerStepKind } from '../typeMeta';
import docsContent from '../docsContent';
import type { AgendaNodeData, DeckNodeData, MeetingNodeData } from '../../../../types/pipeline';

const KINDS = ['deck', 'meeting:create', 'agenda:write'] as const;

describe('agent-loop kinds are registered, not generic server steps', () => {
  it.each(KINDS)('%s has a canvas node component', (kind) => {
    expect(nodeTypes[kind]).toBeTruthy();
  });

  it.each(KINDS)('%s has authored type meta rather than the generic fallback', (kind) => {
    expect(TYPE_META[kind]).toBeTruthy();
    expect(isServerStepKind(kind)).toBe(false);
    // The generic fallback names the card after the raw kind string. A real
    // entry does not.
    expect(metaFor(kind).name).not.toBe(kind);
  });

  it.each(KINDS)('%s has inline docs copy', (kind) => {
    expect(docsContent[kind]).toBeTruthy();
  });

  it('names the kinds exactly as the platform registers them', () => {
    // Guards against the BRIEF.md spelling ('meeting', 'agenda'), which is
    // what §13 says and what the server does not register.
    expect(Object.keys(nodeTypes)).toEqual(expect.arrayContaining([...KINDS]));
    expect(nodeTypes).not.toHaveProperty('meeting');
    expect(nodeTypes).not.toHaveProperty('agenda');
  });
});

describe('DeckConfig', () => {
  const base: DeckNodeData = { type: 'deck' };

  it('round-trips the title', () => {
    const onChange = vi.fn();
    render(<DeckConfig data={base} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('deck-title'), { target: { value: 'Q3 review' } });
    expect(onChange).toHaveBeenCalledWith({ title: 'Q3 review' });
  });

  it('round-trips the document id', () => {
    const onChange = vi.fn();
    render(<DeckConfig data={base} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('deck-document-id'), { target: { value: 'doc-1' } });
    expect(onChange).toHaveBeenCalledWith({ documentId: 'doc-1' });
  });

  it('shows the existing specFrom and offers the handler-real fallback pills', () => {
    render(<DeckConfig data={{ ...base, specFrom: '$.steps.agent:s4.text' }} onChange={() => {}} />);
    expect(screen.getByDisplayValue('$.steps.agent:s4.text')).toBeTruthy();
    expect(screen.getByText('$.deckSpec')).toBeTruthy();
  });

  it('names the fallback paths when nothing is configured', () => {
    render(<DeckConfig data={base} onChange={() => {}} />);
    expect(screen.getByTestId('deck-spec-fallback-hint').textContent).toContain('$.steps.draft.text');
  });

  it('summarises a pinned spec instead of offering it as editable JSON', () => {
    render(
      <DeckConfig
        data={{ ...base, spec: { title: 'Fixture deck', slides: [{ id: 'a' }, { id: 'b' }] } }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('deck-inline-spec').textContent).toContain('2 slides');
    // And it says the pinned spec wins over the path.
    expect(screen.getByTestId('deck-spec-fallback-hint').textContent).toContain('used before this path');
  });
});

describe('MeetingConfig', () => {
  const base: MeetingNodeData = { type: 'meeting:create' };

  it('round-trips team and title', () => {
    const onChange = vi.fn();
    render(<MeetingConfig data={base} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('meeting-team'), { target: { value: 'platform' } });
    expect(onChange).toHaveBeenCalledWith({ team: 'platform' });
    fireEvent.change(screen.getByTestId('meeting-title'), { target: { value: 'Sync' } });
    expect(onChange).toHaveBeenCalledWith({ title: 'Sync' });
  });

  it('describes the default offset in words, and says it is the default', () => {
    render(<MeetingConfig data={base} onChange={() => {}} />);
    const hint = screen.getByTestId('meeting-propose-hint').textContent ?? '';
    expect(hint).toContain('1 day');
    expect(hint).toContain('the default');
  });

  it('disables the offset once an explicit start is set — the handler ignores it', () => {
    render(<MeetingConfig data={{ ...base, startsAt: '2026-09-23T06:00:00.000Z' }} onChange={() => {}} />);
    expect(screen.getByTestId('meeting-propose-in')).toHaveProperty('disabled', true);
  });

  it('says an unparseable start falls back rather than refusing to save it', () => {
    render(<MeetingConfig data={{ ...base, startsAt: 'next tuesday' }} onChange={() => {}} />);
    expect(screen.getByTestId('meeting-starts-at-unusable')).toBeTruthy();
    // Still enabled, because the handler really will use it.
    expect(screen.getByTestId('meeting-propose-in')).toHaveProperty('disabled', false);
  });

  it('states that nothing is booked and nobody is invited', () => {
    render(<MeetingConfig data={base} onChange={() => {}} />);
    const notice = screen.getByTestId('meeting-calendar-notice').textContent ?? '';
    expect(notice).toContain('books no calendar');
    expect(notice).toContain("calendar: 'none'");
  });
});

describe('AgendaConfig', () => {
  const base: AgendaNodeData = { type: 'agenda:write' };

  it('round-trips the title', () => {
    const onChange = vi.fn();
    render(<AgendaConfig data={base} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('agenda-title'), { target: { value: 'Kickoff' } });
    expect(onChange).toHaveBeenCalledWith({ title: 'Kickoff' });
  });

  it('names the fallback paths when nothing is configured', () => {
    render(<AgendaConfig data={base} onChange={() => {}} />);
    expect(screen.getByTestId('agenda-from-hint').textContent).toContain('$.agendaDraft');
  });

  it('says the inline agenda is read FIRST — the opposite of the deck step', () => {
    render(
      <AgendaConfig
        data={{ ...base, agenda: { title: 'A', items: [{ text: 'one' }], owners: [] } }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('agenda-from-hint').textContent).toContain('FIRST');
  });

  it('renders pinned items as items, not as JSON', () => {
    render(
      <AgendaConfig
        data={{
          ...base,
          agenda: { title: 'A', items: [{ text: 'Read it back' }, { text: 'Decide', owner: 'frank' }], owners: [] },
        }}
        onChange={() => {}}
      />,
    );
    const inline = screen.getByTestId('agenda-inline').textContent ?? '';
    expect(inline).toContain('Read it back');
    expect(inline).toContain('frank');
    expect(inline).not.toContain('{');
  });
});
