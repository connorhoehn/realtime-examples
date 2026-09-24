import { describe, expect, it } from 'vitest';
import { nodeViewersOf, workNodePresenceChannel } from '../WorkNodeViewers';

describe('work node presence (NFR #153)', () => {
  it('names the node and the rule that guards it', () => {
    expect(workNodePresenceChannel('wg_node_ab', { documentId: 'deck-1' })).toBe('wgnode:wg_node_ab:doc:deck-1');
    expect(workNodePresenceChannel('wg_node_ab', { runId: 'r-9' })).toBe('wgnode:wg_node_ab:run:r-9');
    expect(workNodePresenceChannel('wg_node_ab', { personId: 'dev-connor' })).toBe('wgnode:wg_node_ab:graph:dev-connor');
    expect(workNodePresenceChannel('wg_node_ab', { documentId: 'a:b' })).toBeNull();
  });

  it('lists everyone else once, newest entry, never me or my other tab', () => {
    const roster = [
      { clientId: 'me', status: 'online', metadata: { userId: 'u-me', displayName: 'Me' }, timestamp: '1' },
      { clientId: 'me-2', status: 'online', metadata: { userId: 'u-me', displayName: 'Me' }, timestamp: '2' },
      { clientId: 'a1', status: 'online', metadata: { userId: 'u-a', displayName: 'Alice' }, timestamp: '1' },
      { clientId: 'a2', status: 'away', metadata: { userId: 'u-a', displayName: 'Alice' }, timestamp: '3' },
      { clientId: 'gone', status: 'offline', metadata: { userId: 'u-b', displayName: 'Bob' }, timestamp: '4' },
    ] as never;
    expect(nodeViewersOf(roster, 'me')).toEqual([{ id: 'u-a', name: 'Alice', idle: true, detail: 'viewing this' }]);
  });
});
