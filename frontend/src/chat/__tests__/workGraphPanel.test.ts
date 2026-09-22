import { sidePanelFromSearch } from '@connorhoehn/ui-components/social';
import {
  closeWorkGraphPanel,
  parseWorkGraphAskInRecordings,
  parseWorkGraphPanel,
  workGraphAskInRecordingsPath,
  workGraphFullPagePath,
  workGraphPanelFromSearch,
  workGraphPanelRef,
  workGraphPanelToSearch,
  workGraphStateFromFullPage,
} from '../workGraphPanel';

const state = {
  personId: 'person:ada', day: '2026-09-19', timezone: 'America/New_York',
  selection: { kind: 'edge' as const, id: 'wg_edge:project-run' },
};

describe('work graph panel URL state', () => {
  test('round-trips node and edge selections through the shared panel form', () => {
    for (const kind of ['node', 'edge'] as const) {
      const expected = { ...state, selection: { kind, id: `wg_${kind}:fixture` } };
      const search = workGraphPanelToSearch(expected);
      expect(workGraphPanelFromSearch(search)).toEqual(expected);
    }
  });

  test('escapes the full-page person id and round-trips state', () => {
    const path = workGraphFullPagePath(state);
    expect(path).toContain('/social/work-graph/person%3Aada?');
    const url = new URL(path, 'https://example.test');
    expect(workGraphStateFromFullPage(decodeURIComponent(url.pathname.split('/').at(-1)!), url.searchParams)).toEqual(state);
  });

  test('rejects malformed dates, kinds, and partial selections', () => {
    expect(parseWorkGraphPanel({ kind: 'graph', id: state.personId, params: { day: state.day, timezone: state.timezone } })).toBeNull();
    expect(parseWorkGraphPanel({ kind: 'work-graph', id: state.personId, params: { day: '2026-02-30', timezone: state.timezone } })).toBeNull();
    expect(parseWorkGraphPanel({ kind: 'work-graph', id: state.personId, params: { day: state.day, timezone: state.timezone, selectionKind: 'node' } })).toBeNull();
    expect(() => workGraphPanelRef({ ...state, timezone: 'Mars/Olympus' })).toThrow(RangeError);
  });

  test('preserves unrelated query parameters on open, close, and restore', () => {
    const opened = workGraphPanelToSearch(state, 'jump=message-7&filter=mine&panel=run:old');
    expect(opened.get('jump')).toBe('message-7');
    expect(opened.get('filter')).toBe('mine');
    expect(parseWorkGraphPanel(sidePanelFromSearch(opened)!)).toEqual(state);
    const closed = closeWorkGraphPanel(opened);
    expect(sidePanelFromSearch(closed)).toBeNull();
    expect(closed.get('jump')).toBe('message-7');
    const restored = workGraphPanelToSearch(state, closed);
    expect(workGraphPanelFromSearch(restored)).toEqual(state);
  });

  test('keeps labels and credentials out of URL state', () => {
    const search = workGraphPanelToSearch(state).toString();
    expect(search).not.toContain('title');
    expect(search).not.toContain('credential');
  });
});

describe('the hidden-Ask deep link into Recordings', () => {
  const ask = {
    from: '/social/chat/dm/dev-connor?panel=work-graph%3Adev-connor',
    transcriptNodeId: 'wg_node_transcript',
    personId: 'dev-connor',
    day: '2026-09-21',
    timezone: 'America/New_York',
    question: 'What did Connor and Frank decide about release risks before noon?',
  };

  it('carries the question, the transcript and the way back on the authorized path', () => {
    const path = workGraphAskInRecordingsPath('/social/recordings/rec-1', ask);
    expect(path.startsWith('/social/recordings/rec-1?')).toBe(true);
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('ask')).toBe('1');
    expect(params.get('transcript')).toBe('wg_node_transcript');
    expect(params.get('person')).toBe('dev-connor');
    expect(params.get('day')).toBe('2026-09-21');
    expect(params.get('timezone')).toBe('America/New_York');
    expect(params.get('question')).toBe(ask.question);
    expect(params.get('from')).toBe(ask.from);
  });

  it('round trips, and refuses a `from` that would leave the app', () => {
    const round = parseWorkGraphAskInRecordings(
      workGraphAskInRecordingsPath('/social/recordings/rec-1', ask).split('?')[1],
    );
    expect(round).toEqual({ ...ask, from: ask.from });

    const offsite = parseWorkGraphAskInRecordings(
      workGraphAskInRecordingsPath('/social/recordings/rec-1', { ...ask, from: 'https://evil.example/x' }).split('?')[1],
    );
    expect(offsite?.from).toBeNull();
    expect(offsite?.transcriptNodeId).toBe('wg_node_transcript');
  });

  it('is not an Ask visit without `ask=1`, nor with a scope it cannot read', () => {
    expect(parseWorkGraphAskInRecordings('room=gateway')).toBeNull();
    expect(parseWorkGraphAskInRecordings('ask=1&transcript=t1')).toBeNull();
    expect(parseWorkGraphAskInRecordings(
      'ask=1&transcript=t1&person=dev-connor&day=2026-13-45&timezone=America/New_York',
    )).toBeNull();
    expect(parseWorkGraphAskInRecordings(
      'ask=1&transcript=../../etc&person=dev-connor&day=2026-09-21&timezone=America/New_York',
    )).toBeNull();
  });
});

describe('which body the panel opens on', () => {
  const base = { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' };

  it('writes `panel.view` only for the lab, so a plain link still means the graph', () => {
    expect(workGraphPanelRef(base).params?.view).toBeUndefined();
    expect(workGraphPanelRef({ ...base, view: 'activity' }).params?.view).toBeUndefined();
    expect(workGraphPanelRef({ ...base, view: 'lab' }).params?.view).toBe('lab');
  });

  it('round trips the lab through the panel ref', () => {
    expect(parseWorkGraphPanel(workGraphPanelRef({ ...base, view: 'lab' }))?.view).toBe('lab');
    expect(parseWorkGraphPanel(workGraphPanelRef(base))?.view).toBeUndefined();
  });

  it('reads a word it does not know as the default body rather than refusing the link', () => {
    const panel = workGraphPanelRef(base);
    const parsed = parseWorkGraphPanel({ ...panel, params: { ...panel.params, view: 'nonsense' } });
    expect(parsed).not.toBeNull();
    expect(parsed?.view).toBeUndefined();
  });
});

describe('how many parallel activities the canvas draws', () => {
  const base = { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' };

  it('writes nothing for the default of two, so a plain link still means two', () => {
    expect(workGraphPanelRef(base).params?.max).toBeUndefined();
    expect(workGraphPanelRef({ ...base, maxEfforts: 2 }).params?.max).toBeUndefined();
    expect(parseWorkGraphPanel(workGraphPanelRef(base))?.maxEfforts).toBeUndefined();
  });

  it('round trips a chosen cap, and zero for all of them', () => {
    expect(workGraphPanelRef({ ...base, maxEfforts: 3 }).params?.max).toBe('3');
    expect(parseWorkGraphPanel(workGraphPanelRef({ ...base, maxEfforts: 3 }))?.maxEfforts).toBe(3);
    expect(workGraphPanelRef({ ...base, maxEfforts: 0 }).params?.max).toBe('0');
    expect(parseWorkGraphPanel(workGraphPanelRef({ ...base, maxEfforts: 0 }))?.maxEfforts).toBe(0);
  });

  it('survives the search-string round trip beside the rest of the panel state', () => {
    const chosen = { ...base, maxEfforts: 5 };
    expect(workGraphPanelToSearch(chosen).get('panel.max')).toBe('5');
    expect(workGraphPanelFromSearch(workGraphPanelToSearch(chosen))).toEqual(chosen);
  });

  it('reads an unusable value as the default rather than refusing the link', () => {
    const panel = workGraphPanelRef(base);
    for (const max of ['all', '-1', '1.5', '100', '']) {
      const parsed = parseWorkGraphPanel({ ...panel, params: { ...panel.params, max } });
      expect(parsed).not.toBeNull();
      expect(parsed?.maxEfforts).toBeUndefined();
    }
  });

  it('carries the cap onto the standalone route, where the fields are unprefixed', () => {
    const chosen = { ...base, maxEfforts: 0 };
    const url = new URL(workGraphFullPagePath(chosen), 'https://example.test');
    expect(url.searchParams.get('max')).toBe('0');
    expect(url.searchParams.get('panel.max')).toBeNull();
    expect(workGraphStateFromFullPage('dev-connor', url.searchParams)).toEqual(chosen);
    expect(workGraphStateFromFullPage('dev-connor', 'day=2026-09-21&timezone=America/New_York')?.maxEfforts)
      .toBeUndefined();
  });
});
