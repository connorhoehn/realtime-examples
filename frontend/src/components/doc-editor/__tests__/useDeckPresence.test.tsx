// useDeckPresence: gateway presence on doc:<id> → who is on the deck and on
// which slide, sharing the socket's single presence entry with chat.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { GatewayContext, resetPresenceEntry, joinPresenceChannel, presenceSetFrame, type PresenceEntry } from '@connorhoehn/realtime-modules/client';
import { deckViewersOf, editingInMyOtherTab, useDeckPresence } from '../useDeckPresence';

function entry(clientId: string, metadata: Record<string, unknown>, extra: Partial<PresenceEntry> = {}): PresenceEntry {
  return { clientId, status: 'online', metadata, channels: ['doc:deck-1'], nodeId: 'n1', timestamp: '2026-09-23T00:00:00Z', lastSeen: '2026-09-23T00:00:00Z', lastHeartbeat: 0, ...extra };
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

describe('deckViewersOf', () => {
  it('drops me (this socket and my other tabs), keeps one row per person, reads their slide', () => {
    const viewers = deckViewersOf([
      entry('me-1', { userId: 'u-connor', displayName: 'Connor' }),
      entry('me-2', { userId: 'u-connor', displayName: 'Connor' }),
      entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', deckSlide: { documentId: 'deck-1', slideId: 's2' } }, { lastSeen: '2026-09-23T00:00:05Z' }),
      entry('f-2', { userId: 'u-frank', displayName: 'Frank Davis', deckSlide: { documentId: 'deck-1', slideId: 's1' } }),
      entry('a-1', { userId: 'u-ann', displayName: 'Ann', deckSlide: { documentId: 'other-deck', slideId: 's9' } }),
    ], 'deck-1', 'me-1', (id) => (id === 's2' ? 'Slide 2 · Delivery' : undefined));
    expect(viewers.map((v) => [v.id, v.slideId, v.location])).toEqual([
      ['u-ann', undefined, undefined],
      ['u-frank', 's2', 'Slide 2 · Delivery'],
    ]);
  });
});

describe('deckViewersOf — editing (NFR #7)', () => {
  it('marks a peer with unsaved edits on THIS deck as editing, not one editing another deck', () => {
    const viewers = deckViewersOf([
      entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', deckEditing: { documentId: 'deck-1' } }),
      entry('a-1', { userId: 'u-ann', displayName: 'Ann', deckEditing: { documentId: 'other-deck' } }),
    ], 'deck-1', 'me-1');
    expect(viewers.map((v) => [v.id, v.editing ?? false, v.detail])).toEqual([
      ['u-ann', false, 'viewing this deck'],
      ['u-frank', true, 'editing this deck'],
    ]);
  });

  it('notices my own other tab with unsaved edits (the owner is the one editor today)', () => {
    const roster = [
      entry('me-1', { userId: 'u-connor' }),
      entry('me-2', { userId: 'u-connor', deckEditing: { documentId: 'deck-1' } }),
    ];
    expect(editingInMyOtherTab(roster, 'deck-1', 'me-1')).toBe(true);
    expect(editingInMyOtherTab(roster, 'deck-1', 'me-2')).toBe(false);
    expect(editingInMyOtherTab(roster, 'other-deck', 'me-1')).toBe(false);
  });

  it('says so while this tab has unsaved edits and takes it back after a save', () => {
    const { wrapper, sent } = gateway();
    const { rerender, unmount } = renderHook(
      ({ editing }: { editing: boolean }) => useDeckPresence({ documentId: 'deck-1', selectedSlideId: null, editing }),
      { wrapper, initialProps: { editing: true } },
    );
    const meta = () => sent.filter((f) => f.action === 'set').at(-1)!.metadata as Record<string, unknown>;
    expect(meta().deckEditing).toEqual({ documentId: 'deck-1' });
    rerender({ editing: false });
    expect(meta().deckEditing).toBeUndefined();
    unmount();
  });
});

describe('useDeckPresence', () => {
  it('joins doc:<id> without dropping the chat channel, and says which slide is on the stage', () => {
    const { wrapper, sent } = gateway();
    const releaseChat = joinPresenceChannel('general');
    presenceSetFrame({ metadata: { displayName: 'Connor', userId: 'u-connor' } });
    const { rerender, unmount } = renderHook(
      ({ slide }: { slide: string | null }) => useDeckPresence({ documentId: 'deck-1', selectedSlideId: slide }),
      { wrapper, initialProps: { slide: 's1' } },
    );
    rerender({ slide: 's3' });
    const sets = sent.filter((f) => f.action === 'set');
    expect(sets.at(-1)).toMatchObject({
      channels: ['general', 'doc:deck-1'],
      metadata: { displayName: 'Connor', userId: 'u-connor', deckSlide: { documentId: 'deck-1', slideId: 's3' } },
    });
    const before = sent.length;
    unmount();
    const after = sent.slice(before).filter((f) => f.action === 'set');
    expect(after.at(-1)).toMatchObject({ channels: ['general'], metadata: { displayName: 'Connor', userId: 'u-connor' } });
    expect((after.at(-1)!.metadata as Record<string, unknown>).deckSlide).toBeUndefined();
    releaseChat();
  });

  it('maps a peer on another replica (update via the relay) onto their slide', () => {
    const { wrapper, emit } = gateway();
    const { result } = renderHook(() => useDeckPresence({ documentId: 'deck-1', selectedSlideId: 's1' }), { wrapper });
    emit({ type: 'presence', action: 'update', presence: entry('f-1', { userId: 'u-frank', displayName: 'Frank Davis', deckSlide: { documentId: 'deck-1', slideId: 's2' } }, { nodeId: 'gateway-b' }) });
    expect(result.current.slideViewers.s2?.map((v) => v.name)).toEqual(['Frank Davis']);
    emit({ type: 'presence', action: 'update', presence: entry('f-1', { userId: 'u-frank', _left: ['doc:deck-1'] }, { channels: ['general', 'doc:deck-1'] }) });
    expect(result.current.viewers).toEqual([]);
  });
});
