import { sidePanelFromSearch } from '@connorhoehn/ui-components/social';
import {
  closeWorkGraphPanel,
  parseWorkGraphPanel,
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
