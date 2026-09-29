import { describe, expect, it } from 'vitest';
import { sidePanelFromSearch } from '@connorhoehn/ui-components/social';
import { labPanelRef, labRunIdOf, migrateLabSearch } from '../labPanel';

describe('labPanel', () => {
  it('addresses a loop as the lab side panel', () => {
    expect(labPanelRef('run-7')).toEqual({ kind: 'lab', id: 'run-7' });
    expect(labRunIdOf({ kind: 'lab', id: 'run-7' })).toBe('run-7');
    expect(labRunIdOf({ kind: 'run', id: 'p:run-7' })).toBeNull();
    expect(labRunIdOf(null)).toBeNull();
  });

  it('rewrites ?lab= to ?panel=lab:, keeping the other params and replacing any open pane', () => {
    const next = migrateLabSearch(new URLSearchParams('channel=general&lab=run-7&doc=d1&workGraphFull=1'))!;
    expect(next.get('lab')).toBeNull();
    expect(next.get('channel')).toBe('general');
    expect(next.get('workGraphFull')).toBeNull();
    expect(sidePanelFromSearch(next)).toEqual({ kind: 'lab', id: 'run-7' });
  });

  it('has nothing to migrate without ?lab=, and drops an empty one', () => {
    expect(migrateLabSearch(new URLSearchParams('channel=general'))).toBeNull();
    expect(migrateLabSearch(new URLSearchParams('channel=general&lab='))!.toString()).toBe('channel=general');
  });
});
