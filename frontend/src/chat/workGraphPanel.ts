import { sidePanelFromSearch, sidePanelToSearch, type ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { WORK_ACTIVITY_DEFAULT_MAX_EFFORTS } from '@connorhoehn/ui-components/graph';

export type WorkGraphPanelSelection = { kind: 'node' | 'edge'; id: string };

/** Which body the activity panel is showing — the graph, or the Computer Lab. */
export type WorkGraphPanelView = 'activity' | 'lab';

export interface WorkGraphPanelState {
  personId: string;
  day: string;
  timezone: string;
  selection?: WorkGraphPanelSelection;
  /**
   * Omitted for the graph, which is the default and must stay the URL a link
   * without this key means. Only `lab` is ever written.
   */
  view?: WorkGraphPanelView;
  /**
   * How many parallel efforts the canvas may draw at once, as
   * `WorkActivityCanvas` counts them: a positive number, or
   * `WORK_ACTIVITY_ALL_EFFORTS` (0) for every effort.
   *
   * Omitted for the renderer's own default of two, so a link written before
   * this control existed — and every link where the reader never touched it —
   * keeps meaning exactly what it meant.
   */
  maxEfforts?: number;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validDay(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validTimezone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}

function validState(state: WorkGraphPanelState): boolean {
  return SAFE_ID.test(state.personId) && validDay(state.day) && validTimezone(state.timezone)
    && (!state.selection || SAFE_ID.test(state.selection.id))
    && (state.maxEfforts === undefined || validMaxEfforts(state.maxEfforts));
}

function validMaxEfforts(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 99;
}

/**
 * A hand-edited or stale cap is not an error: an unreadable value simply means
 * the reader never chose one, which is the default of two.
 */
function parseMaxEfforts(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,2}$/.test(value)) return undefined;
  const count = Number(value);
  return validMaxEfforts(count) ? count : undefined;
}

/** The written value, or nothing at all when the cap is the renderer's default. */
function maxEffortsParam(state: WorkGraphPanelState): string | undefined {
  return state.maxEfforts !== undefined && state.maxEfforts !== WORK_ACTIVITY_DEFAULT_MAX_EFFORTS
    ? String(state.maxEfforts)
    : undefined;
}

export function workGraphPanelRef(state: WorkGraphPanelState): ChatSidePanelRef {
  if (!validState(state)) throw new RangeError('invalid work graph panel state');
  const max = maxEffortsParam(state);
  return {
    kind: 'work-graph',
    id: state.personId,
    params: {
      day: state.day,
      timezone: state.timezone,
      ...(state.selection ? { selectionKind: state.selection.kind, selectionId: state.selection.id } : {}),
      ...(state.view === 'lab' ? { view: 'lab' } : {}),
      ...(max !== undefined ? { max } : {}),
    },
  };
}

export function parseWorkGraphPanel(panel: ChatSidePanelRef): WorkGraphPanelState | null {
  if (panel.kind !== 'work-graph') return null;
  const day = panel.params?.day;
  const timezone = panel.params?.timezone;
  if (!day || !timezone) return null;
  const selectionKind = panel.params?.selectionKind;
  const selectionId = panel.params?.selectionId;
  // An unknown word is the graph, not an error: a stale or hand-edited link
  // should land on the panel's default body rather than refuse to open.
  const view = panel.params?.view === 'lab' ? 'lab' as const : undefined;
  const maxEfforts = parseMaxEfforts(panel.params?.max);
  if ((selectionKind === undefined) !== (selectionId === undefined)) return null;
  if (selectionKind !== undefined && selectionKind !== 'node' && selectionKind !== 'edge') return null;
  const state: WorkGraphPanelState = {
    personId: panel.id,
    day,
    timezone,
    ...(selectionKind && selectionId ? { selection: { kind: selectionKind, id: selectionId } } : {}),
    ...(view ? { view } : {}),
    ...(maxEfforts !== undefined ? { maxEfforts } : {}),
  };
  return validState(state) ? state : null;
}

export function workGraphPanelFromSearch(search: string | URLSearchParams): WorkGraphPanelState | null {
  const panel = sidePanelFromSearch(search);
  return panel ? parseWorkGraphPanel(panel) : null;
}

/** Writes or restores split-panel state while retaining unrelated query keys. */
export function workGraphPanelToSearch(state: WorkGraphPanelState, search?: string | URLSearchParams): URLSearchParams {
  return sidePanelToSearch(workGraphPanelRef(state), search);
}

/** Closes any side panel while retaining unrelated query keys. */
export function closeWorkGraphPanel(search?: string | URLSearchParams): URLSearchParams {
  return sidePanelToSearch(null, search);
}

/**
 * Where a standalone full page goes when it is closed.
 *
 * Only an in-app Social path is accepted. A `from` is an ordinary query
 * parameter, so anyone can put anything in it; a scheme, a protocol-relative
 * `//host`, a backslash or a path outside `/social/` would turn Close into an
 * open redirect, and `/social/chat` is the honest fallback.
 */
export const WORK_GRAPH_DEFAULT_RETURN = '/social/chat';

export function isSocialReturnPath(value: string | null | undefined): value is string {
  if (!value || value.length > 512) return false;
  if (!value.startsWith('/social/')) return false;
  if (value.startsWith('//') || value.includes('\\')) return false;
  // A second path segment is required, so `/social/` alone is not a destination.
  return /^\/social\/[A-Za-z0-9][A-Za-z0-9._~:@!$&'()*+,;=%/-]*(\?[^#]*)?$/.test(value);
}

export function workGraphFullPageReturnPath(search: string | URLSearchParams): string {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search);
  const from = params.get('from');
  return isSocialReturnPath(from) ? from : WORK_GRAPH_DEFAULT_RETURN;
}

/**
 * Full-page view of the same person/day/selection. Viewport stays in scoped
 * memory. `from` carries the conversation the graph was opened beside, so
 * closing the page lands back in it rather than on a bare conversation list.
 */
export function workGraphFullPagePath(
  state: WorkGraphPanelState,
  search?: string | URLSearchParams,
  from?: string | null,
): string {
  if (!validState(state)) throw new RangeError('invalid work graph panel state');
  const params = search instanceof URLSearchParams ? new URLSearchParams(search) : new URLSearchParams(search ?? '');
  for (const key of ['day', 'timezone', 'selectionKind', 'selectionId', 'max', 'panel', 'doc', 'from', 'workGraphFull']) params.delete(key);
  for (const key of [...params.keys()]) if (key.startsWith('panel.')) params.delete(key);
  params.set('day', state.day);
  params.set('timezone', state.timezone);
  // The standalone route reads UNPREFIXED fields, so the cap travels as `max`
  // rather than `panel.max` — popping out keeps the lanes the reader chose.
  const max = maxEffortsParam(state);
  if (max !== undefined) params.set('max', max);
  if (state.selection) {
    params.set('selectionKind', state.selection.kind);
    params.set('selectionId', state.selection.id);
  }
  if (isSocialReturnPath(from)) params.set('from', from);
  return `/social/work-graph/${encodeURIComponent(state.personId)}?${params.toString()}`;
}

/**
 * The standalone route's own search, with only the selection replaced. The
 * page parser reads UNPREFIXED fields, so writing `panel.*` here (as the split
 * panel does) left the selection unreadable and polluted the URL.
 */
export function workGraphFullPageSelectionSearch(
  selection: WorkGraphPanelSelection | null,
  search: string | URLSearchParams,
): URLSearchParams {
  const params = search instanceof URLSearchParams ? new URLSearchParams(search) : new URLSearchParams(search);
  params.delete('selectionKind');
  params.delete('selectionId');
  if (selection && SAFE_ID.test(selection.id)) {
    params.set('selectionKind', selection.kind);
    params.set('selectionId', selection.id);
  }
  return params;
}

/** The reader's own IANA zone, UTC when the runtime cannot say. */
export function viewerTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The calendar day it is now in `timezone`, as `YYYY-MM-DD`. */
export function todayIn(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function workGraphStateFromFullPage(personId: string, search: string | URLSearchParams): WorkGraphPanelState | null {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search);
  // A bare link — `/social/work-graph/<person>` with no day or zone — is the
  // person's activity today, in the reader's own zone: what the pop-out link
  // carries explicitly. It used to refuse ("This work graph link is invalid"),
  // which is no answer to a link typed or pasted by hand.
  const day = params.get('day') ?? todayIn(viewerTimezone());
  const timezone = params.get('timezone') ?? viewerTimezone();
  const selectionKind = params.get('selectionKind');
  const selectionId = params.get('selectionId');
  if ((selectionKind === null) !== (selectionId === null)) return null;
  if (selectionKind !== null && selectionKind !== 'node' && selectionKind !== 'edge') return null;
  const maxEfforts = parseMaxEfforts(params.get('max') ?? undefined);
  const state: WorkGraphPanelState = {
    personId,
    day,
    timezone,
    ...(selectionKind && selectionId ? { selection: { kind: selectionKind, id: selectionId } } : {}),
    ...(maxEfforts !== undefined ? { maxEfforts } : {}),
  };
  return validState(state) ? state : null;
}

/**
 * The hidden-Ask deep link: a recording's own route, carrying the question
 * the reader is about to put to its transcript.
 *
 * The recording path is the one the authorized exchange answered with — it is
 * never built here. Everything appended is the reader's own context: the
 * conversation the answer belongs in, the transcript node the question is
 * addressed to, the scope that node lives in, and a draft they can edit. None
 * of it is a grant; the Ask route re-authorizes the transcript for itself.
 */
export interface WorkGraphAskInRecordings {
  /** The conversation the private answer card belongs to. */
  from?: string | null;
  transcriptNodeId: string;
  personId: string;
  day: string;
  timezone: string;
  /** Drafted from the transcript's own words; the reader may rewrite it. */
  question?: string;
}

export function workGraphAskInRecordingsPath(recordingPath: string, ask: WorkGraphAskInRecordings): string {
  const params = new URLSearchParams();
  params.set('ask', '1');
  params.set('transcript', ask.transcriptNodeId);
  params.set('person', ask.personId);
  params.set('day', ask.day);
  params.set('timezone', ask.timezone);
  if (ask.question) params.set('question', ask.question);
  if (isSocialReturnPath(ask.from)) params.set('from', ask.from);
  return `${recordingPath}?${params.toString()}`;
}

/** What the Recordings page reads back, or null when this is not an Ask visit. */
export function parseWorkGraphAskInRecordings(
  search: string | URLSearchParams,
): (WorkGraphAskInRecordings & { from: string | null }) | null {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search);
  if (params.get('ask') !== '1') return null;
  const transcriptNodeId = params.get('transcript');
  const personId = params.get('person');
  const day = params.get('day');
  const timezone = params.get('timezone');
  if (!transcriptNodeId || !personId || !day || !timezone) return null;
  if (!SAFE_ID.test(transcriptNodeId)) return null;
  const state: WorkGraphPanelState = { personId, day, timezone };
  if (!validState(state)) return null;
  const from = params.get('from');
  const question = params.get('question');
  return {
    transcriptNodeId,
    personId,
    day,
    timezone,
    from: isSocialReturnPath(from) ? from : null,
    ...(question ? { question: question.slice(0, 500) } : {}),
  };
}
