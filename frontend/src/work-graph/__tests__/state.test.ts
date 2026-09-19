import { describe, expect, it } from 'vitest';
import { createWorkGraphViewState, reduceWorkGraphViewState } from '../state';

describe('work graph split/full state', () => {
  it('retains draft, node or edge selection, and viewport across mode changes', () => {
    let state = createWorkGraphViewState({ personId: 'owner', day: '2026-09-19', timezone: 'UTC' }, 'unsent words');
    state = reduceWorkGraphViewState(state, { type: 'set-selection', selection: { kind: 'edge', id: 'edge-1' } });
    state = reduceWorkGraphViewState(state, { type: 'set-viewport', viewport: { x: 42, y: -8, zoom: 1.4 } });
    const splitState = state;
    state = reduceWorkGraphViewState(state, { type: 'set-mode', mode: 'full' });
    state = reduceWorkGraphViewState(state, { type: 'set-mode', mode: 'split' });

    expect(state).toEqual(splitState);
  });

  it('clears graph-specific selection/viewport but preserves the unsent draft on scope change', () => {
    let state = createWorkGraphViewState({ personId: 'owner-a', day: '2026-09-19', timezone: 'UTC' }, 'keep me');
    state = reduceWorkGraphViewState(state, { type: 'set-selection', selection: { kind: 'node', id: 'node-1' } });
    state = reduceWorkGraphViewState(state, { type: 'set-viewport', viewport: { x: 12, y: 10, zoom: 2 } });
    state = reduceWorkGraphViewState(state, {
      type: 'set-scope', personId: 'owner-b', day: '2026-09-18', timezone: 'America/New_York',
    });
    expect(state).toMatchObject({
      personId: 'owner-b', day: '2026-09-18', timezone: 'America/New_York',
      draft: 'keep me', selection: null, viewport: { x: 0, y: 0, zoom: 1 },
    });
  });
});
