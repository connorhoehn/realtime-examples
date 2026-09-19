import type { WorkGraphSelection, WorkGraphViewport } from './contracts';

export type WorkGraphViewMode = 'split' | 'full';

export interface WorkGraphViewState {
  personId: string;
  day: string;
  timezone: string;
  mode: WorkGraphViewMode;
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
  /** The host mirrors its current unsent composer value here before mode changes. */
  draft: string;
}
export type WorkGraphViewAction =
  | { type: 'set-mode'; mode: WorkGraphViewMode }
  | { type: 'set-selection'; selection: WorkGraphSelection }
  | { type: 'set-viewport'; viewport: WorkGraphViewport }
  | { type: 'set-draft'; draft: string }
  | { type: 'set-scope'; personId: string; day: string; timezone: string };

export const DEFAULT_WORK_GRAPH_VIEWPORT: WorkGraphViewport = { x: 0, y: 0, zoom: 1 };

export function createWorkGraphViewState(
  scope: Pick<WorkGraphViewState, 'personId' | 'day' | 'timezone'>,
  draft = '',
): WorkGraphViewState {
  return {
    ...scope,
    mode: 'split',
    selection: null,
    viewport: DEFAULT_WORK_GRAPH_VIEWPORT,
    draft,
  };
}

/** Mode changes are intentionally lossless for graph and composer state. */
export function reduceWorkGraphViewState(
  state: WorkGraphViewState,
  action: WorkGraphViewAction,
): WorkGraphViewState {
  switch (action.type) {
    case 'set-mode': return { ...state, mode: action.mode };
    case 'set-selection': return { ...state, selection: action.selection };
    case 'set-viewport': return { ...state, viewport: action.viewport };
    case 'set-draft': return { ...state, draft: action.draft };
    case 'set-scope':
      return {
        ...state,
        personId: action.personId,
        day: action.day,
        timezone: action.timezone,
        selection: null,
        viewport: DEFAULT_WORK_GRAPH_VIEWPORT,
      };
  }
}
