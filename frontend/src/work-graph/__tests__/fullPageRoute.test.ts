import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  WORK_GRAPH_DEFAULT_RETURN,
  isSocialReturnPath,
  parseWorkGraphPanel,
  workGraphFullPagePath,
  workGraphFullPageReturnPath,
  workGraphFullPageSelectionSearch,
  workGraphPanelRef,
  workGraphStateFromFullPage,
} from '../../chat/workGraphPanel';
import { channelFromConversationPath, conversationPath } from '../../chat/conversationPath';

const appSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../app/App.tsx'),
  'utf8',
);

const state = {
  personId: 'dev-carol',
  day: '2026-09-21',
  timezone: 'America/New_York',
  selection: { kind: 'node' as const, id: 'node-1' },
};

describe('Work Graph full-page route registration', () => {
  it('lazy-loads the standalone authorized Work Graph page', () => {
    expect(appSource).toContain("import('../work-graph/WorkGraphFullPage')");
    const start = appSource.indexOf('<Route path="/social/work-graph/:personId"');
    expect(start).toBeGreaterThan(-1);
    const route = appSource.slice(start, appSource.indexOf('} />', start));
    expect(route).toMatch(/<WorkGraphFullPage\s*\/>/);
    expect(route).not.toMatch(/<MessagesPage\b/);
  });
});

describe('a bare standalone link', () => {
  it('is today in the reader’s own zone, not an invalid link', () => {
    const parsed = workGraphStateFromFullPage('dev-carol', '');
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    expect(parsed).toEqual({ personId: 'dev-carol', day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), timezone: zone });
    expect(parsed?.day).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
    // Either given alone is kept; the other defaults.
    expect(workGraphStateFromFullPage('dev-carol', '?timezone=Europe%2FLondon')?.timezone).toBe('Europe/London');
    expect(workGraphStateFromFullPage('dev-carol', '?day=2026-09-01')?.day).toBe('2026-09-01');
    // A half selection is still refused.
    expect(workGraphStateFromFullPage('dev-carol', '?selectionKind=node')).toBeNull();
  });
});

describe('the standalone link round-trips exactly', () => {
  it('carries person, day, timezone and selection back out unchanged', () => {
    const path = workGraphFullPagePath(state);
    const search = path.slice(path.indexOf('?'));
    expect(workGraphStateFromFullPage('dev-carol', search)).toEqual(state);
  });

  it('carries the originating conversation and hands it back to Close', () => {
    const from = conversationPath('chat:dm:dev-carol:frank', 'frank');
    expect(from).toBe('/social/chat/dm/dev-carol');
    const path = workGraphFullPagePath(state, '', from);
    const search = path.slice(path.indexOf('?'));
    expect(new URLSearchParams(search).get('from')).toBe(from);
    expect(workGraphFullPageReturnPath(search)).toBe(from);
    // The return path still parses as the conversation a reference belongs to.
    expect(channelFromConversationPath(from, 'frank')).toBe('chat:dm:dev-carol:frank');
  });

  it('drops split-panel keys rather than carrying them onto a page with no panel', () => {
    const path = workGraphFullPagePath(state, 'panel=work-graph%3Adev-carol&panel.day=2026-01-01&workGraphFull=1&keep=yes');
    const params = new URLSearchParams(path.slice(path.indexOf('?')));
    expect(params.get('panel')).toBeNull();
    expect(params.get('panel.day')).toBeNull();
    expect(params.get('workGraphFull')).toBeNull();
    expect(params.get('keep')).toBe('yes');
  });

  it('refuses a return destination that is not an in-app Social path', () => {
    for (const hostile of [
      'https://evil.test/social/chat',
      '//evil.test/social/chat',
      '/documents/1',
      '/social/',
      'javascript:alert(1)',
      '\\\\evil.test',
      null,
    ]) {
      expect(isSocialReturnPath(hostile)).toBe(false);
      expect(workGraphFullPageReturnPath(new URLSearchParams(hostile ? { from: hostile } : {})))
        .toBe(WORK_GRAPH_DEFAULT_RETURN);
      // A refused destination is also never written into the link.
      expect(workGraphFullPagePath(state, '', hostile)).not.toContain('from=');
    }
    expect(isSocialReturnPath('/social/chat/c/general?jump=m1')).toBe(true);
  });

  it('writes the standalone selection unprefixed, where its own parser reads it', () => {
    const before = workGraphFullPagePath(state, '', '/social/chat/c/general');
    const search = new URLSearchParams(before.slice(before.indexOf('?')));

    const changed = workGraphFullPageSelectionSearch({ kind: 'edge', id: 'edge-9' }, search);
    expect(changed.get('selectionKind')).toBe('edge');
    expect(changed.get('selectionId')).toBe('edge-9');
    // Not `panel.*`, which this route's parser never reads, and no stray panel.
    expect([...changed.keys()].some((key) => key.startsWith('panel'))).toBe(false);
    expect(changed.get('from')).toBe('/social/chat/c/general');
    expect(workGraphStateFromFullPage('dev-carol', changed)).toEqual({
      ...state,
      selection: { kind: 'edge', id: 'edge-9' },
    });

    const cleared = workGraphFullPageSelectionSearch(null, changed);
    expect(cleared.get('selectionKind')).toBeNull();
    expect(cleared.get('selectionId')).toBeNull();
    expect(workGraphStateFromFullPage('dev-carol', cleared)).toEqual({
      personId: 'dev-carol', day: state.day, timezone: state.timezone,
    });
  });

  it('keeps the split panel round-trip prefixed, as its own parser reads it', () => {
    const ref = workGraphPanelRef(state);
    expect(parseWorkGraphPanel(ref)).toEqual(state);
    expect(ref.params).toEqual({
      day: state.day,
      timezone: state.timezone,
      selectionKind: 'node',
      selectionId: 'node-1',
    });
  });
});
