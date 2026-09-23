// usePipelinePresence: gateway presence on pipeline:<id> and the `pipelines`
// hub → who has a pipeline open, sharing the socket's single presence entry
// with chat and any open deck.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { GatewayContext, resetPresenceEntry, joinPresenceChannel, presenceSetFrame, type PresenceEntry } from '@connorhoehn/realtime-modules/client';
import {
  directoryPresenceOf,
  pipelineEditorsOf,
  usePipelinePresence,
  usePipelinesDirectoryPresence,
} from '../hooks/usePipelinePresence';

function entry(clientId: string, metadata: Record<string, unknown>, extra: Partial<PresenceEntry> = {}): PresenceEntry {
  return { clientId, status: 'online', metadata, channels: ['pipelines'], nodeId: 'n1', timestamp: '2026-09-23T00:00:00Z', lastSeen: '2026-09-23T00:00:00Z', lastHeartbeat: 0, ...extra };
}

function gateway() {
  const handlers = new Set<(msg: unknown) => void>();
  const sent: Record<string, unknown>[] = [];
  const value = {
    connectionState: 'connected', lastError: null, sessionToken: null, clientId: 'me-1', currentChannel: 'general',
    switchChannel: () => undefined, sendMessage: () => undefined, disconnect: () => undefined, reconnect: () => undefined,
    send: (msg: Record<string, unknown>) => { sent.push(msg); },
    subscribe: () => undefined, unsubscribe: () => undefined, publish: () => undefined,
    onMessage: (h: (msg: unknown) => void) => { handlers.add(h); return () => handlers.delete(h); },
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <GatewayContext.Provider value={value as never}>{children}</GatewayContext.Provider>
  );
  const emit = (msg: unknown) => act(() => { for (const h of handlers) h(msg); });
  return { wrapper, sent, emit };
}

beforeEach(() => { resetPresenceEntry(); });

describe('pipelineEditorsOf / directoryPresenceOf', () => {
  const roster = [
    entry('me-1', { userId: 'u-connor', displayName: 'Connor', pipelineEditing: { pipelineId: 'p-a' } }),
    entry('me-2', { userId: 'u-connor', displayName: 'Connor', pipelineEditing: { pipelineId: 'p-b' } }),
    entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', pipelineEditing: { pipelineId: 'p-a' } }, { lastSeen: '2026-09-23T00:00:05Z' }),
    entry('f-2', { userId: 'u-frank', displayName: 'Frank Davis', pipelineEditing: { pipelineId: 'p-b' } }),
    entry('a-1', { userId: 'u-ann', displayName: 'Ann', pipelineEditing: { pipelineId: 'p-b' } }),
    entry('g-1', { userId: 'u-gone', displayName: 'Gone' }, { status: 'offline' }),
    entry('r-1', { userId: 'u-reader', displayName: 'Reader' }), // subscribed only, no pipeline
  ];

  it('drops me (this socket and my other tabs) and the offline; one row per person, newest tab wins', () => {
    expect(pipelineEditorsOf(roster, 'me-1').map((v) => [v.id, v.pipelineId])).toEqual([
      ['u-ann', 'p-b'], ['u-frank', 'p-a'], ['u-reader', undefined],
    ]);
  });

  it('the byline keeps only the people on this pipeline (Frank through his p-b tab) and anyone whose entry names none', () => {
    expect(pipelineEditorsOf(roster, 'me-1', 'p-b').map((v) => [v.id, v.pipelineId])).toEqual([['u-ann', 'p-b'], ['u-frank', 'p-b'], ['u-reader', undefined]]);
    expect(pipelineEditorsOf(roster, 'me-1', 'p-zzz').map((v) => v.id)).toEqual(['u-reader']);
  });

  it('a subscribe-only directory tab (no own entry) still drops my editor tabs when told my user id', () => {
    const others = roster.filter((e) => e.clientId !== 'me-1');
    expect(Object.keys(directoryPresenceOf(others, 'dir-tab')).sort()).toEqual(['p-a', 'p-b']);
    expect(directoryPresenceOf(others, 'dir-tab')['p-b'].map((v) => v.name)).toEqual(['Ann', 'Connor']);
    expect(directoryPresenceOf(others, 'dir-tab', 'u-connor')['p-b'].map((v) => v.name)).toEqual(['Ann']);
  });

  it('the directory groups by the pipeline each person has open; a plain reader is on no row', () => {
    const byPipeline = directoryPresenceOf(roster, 'me-1');
    expect(Object.keys(byPipeline).sort()).toEqual(['p-a', 'p-b']);
    expect(byPipeline['p-a'].map((v) => v.name)).toEqual(['Frank Davis']);
    expect(byPipeline['p-b'].map((v) => v.name)).toEqual(['Ann']);
  });
});

describe('usePipelinePresence (editor)', () => {
  it('joins pipeline:<id> and the hub without dropping chat, names the pipeline, and takes it all back on unmount', () => {
    const { wrapper, sent } = gateway();
    const releaseChat = joinPresenceChannel('general');
    presenceSetFrame({ metadata: { displayName: 'Connor', userId: 'u-connor' } });
    const { unmount } = renderHook(() => usePipelinePresence('p-a'), { wrapper });
    const sets = sent.filter((f) => f.action === 'set');
    expect(sets.at(-1)).toMatchObject({
      channels: ['general', 'pipeline:p-a', 'pipelines'],
      metadata: { displayName: 'Connor', userId: 'u-connor', pipelineEditing: { pipelineId: 'p-a' } },
    });
    expect(sent.filter((f) => f.action === 'subscribe').map((f) => f.channel)).toEqual(['pipeline:p-a', 'pipelines']);
    const before = sent.length;
    unmount();
    const after = sent.slice(before).filter((f) => f.action === 'set');
    expect(after.at(-1)).toMatchObject({ channels: ['general'], metadata: { displayName: 'Connor', userId: 'u-connor' } });
    expect((after.at(-1)!.metadata as Record<string, unknown>).pipelineEditing).toBeUndefined();
    releaseChat();
  });

  it('the byline is the pipeline channel roster, others only', () => {
    const { wrapper, emit } = gateway();
    const { result } = renderHook(() => usePipelinePresence('p-a'), { wrapper });
    emit({ type: 'presence', action: 'subscribed', channel: 'pipeline:p-a', presence: [
      entry('me-1', { userId: 'u-connor', displayName: 'Connor' }, { channels: ['pipeline:p-a'] }),
      entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis' }, { channels: ['pipeline:p-a'] }),
    ] });
    expect(result.current.map((v) => [v.id, v.name, v.detail])).toEqual([['u-frank', 'Frank Davis', 'editing this pipeline']]);
    emit({ type: 'presence', action: 'offline', clientId: 'f-1' });
    expect(result.current).toEqual([]);
  });
});

describe('usePipelinesDirectoryPresence (directory)', () => {
  it('subscribes to the hub without being present, and groups editors by pipeline', () => {
    const { wrapper, sent, emit } = gateway();
    const { result } = renderHook(() => usePipelinesDirectoryPresence(), { wrapper });
    expect(sent.filter((f) => f.action === 'set')).toEqual([]);
    expect(sent.filter((f) => f.action === 'subscribe').map((f) => f.channel)).toEqual(['pipelines']);
    emit({ type: 'presence', action: 'subscribed', channel: 'pipelines', presence: [
      entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', pipelineEditing: { pipelineId: 'p-a' } }),
    ] });
    expect(Object.keys(result.current)).toEqual(['p-a']);
    emit({ type: 'presence', action: 'update', presence: entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', pipelineEditing: { pipelineId: 'p-b' } }) });
    expect(Object.keys(result.current)).toEqual(['p-b']);
    emit({ type: 'presence', action: 'update', presence: entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis' }) });
    expect(result.current).toEqual({});
  });
});
