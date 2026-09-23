// The documents explorer's right column starts folded on both surfaces and
// remembers the reader's choice per surface — the sidebar's contract, on the
// other side of the page. It used to open itself beside a file on a wide
// window, a static column nobody asked for (the mockups fold it to a rail).
import { describe, expect, it, vi } from 'vitest';
import {
  WORKBENCH_DEFAULT_STATE,
  readWorkbenchState,
  workbenchStorageKey,
  writeWorkbenchState,
} from '../workbenchPreference';

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    map,
  };
}

describe('workbenchPreference', () => {
  it('starts folded beside a file and beside the list, whatever the window width', () => {
    expect(WORKBENCH_DEFAULT_STATE).toEqual({ document: 'collapsed', list: 'collapsed' });
    expect(readWorkbenchState(memoryStorage(), 'document')).toBe('collapsed');
    expect(readWorkbenchState(memoryStorage(), 'list')).toBe('collapsed');
  });

  it('keeps the keys the explorer wrote before, so a remembered choice still applies', () => {
    expect(workbenchStorageKey('document')).toBe('documents:column:state');
    expect(workbenchStorageKey('list')).toBe('documents:column:state:list');
    expect(readWorkbenchState(memoryStorage({ 'documents:column:state': 'wide' }), 'document')).toBe('wide');
  });

  it('remembers per surface: opening it on a document leaves the list folded', () => {
    const storage = memoryStorage();
    writeWorkbenchState(storage, 'document', 'open');
    expect(readWorkbenchState(storage, 'document')).toBe('open');
    expect(readWorkbenchState(storage, 'list')).toBe('collapsed');
  });

  it('junk, an older format and a throwing storage all read as the default', () => {
    expect(readWorkbenchState(memoryStorage({ 'documents:column:state': '1' }), 'document')).toBe('collapsed');
    expect(readWorkbenchState({ getItem: () => { throw new Error('blocked'); } }, 'document')).toBe('collapsed');
    expect(readWorkbenchState(null, 'list')).toBe('collapsed');
    const write = vi.fn(() => { throw new Error('quota'); });
    expect(() => writeWorkbenchState({ setItem: write }, 'document', 'open')).not.toThrow();
  });
});
