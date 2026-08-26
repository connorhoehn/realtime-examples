// frontend/src/hooks/__tests__/useAwareness.test.ts

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import * as Y from 'yjs';
import { GatewayProvider } from '@connorhoehn/realtime-modules/client';
import { useAwareness } from '../useAwareness';
import { setCallIdentity, __resetCallIdentityForTests } from '../useCallIdentity';

afterEach(() => __resetCallIdentityForTests());

// queueMicrotask + setParticipants need an extra React tick to commit.
async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useAwareness', () => {
  it('returns empty participants when provider is null', () => {
    const { result } = renderHook(() =>
      useAwareness(null, {
        userId: 'u1',
        displayName: 'Alice',
        color: '#f00',
        mode: 'editor',
      }),
    );
    expect(result.current.participants).toEqual([]);
  });

  it('derives participants from awareness state (excluding self)', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());

    const { result } = renderHook(() =>
      useAwareness(provider, {
        userId: 'u1',
        displayName: 'Alice',
        color: '#f00',
        mode: 'editor',
      }),
    );

    // Simulate a remote client by setting awareness state on a fake clientID.
    act(() => {
      provider.awareness.states.set(999, {
        user: {
          userId: 'u2',
          displayName: 'Bob',
          color: '#0f0',
          mode: 'editor',
          currentSectionId: null,
          lastSeen: Date.now(),
          idle: false,
        },
      });
      // Manually fire the change event — 999 was "added"
      provider.awareness.emit('change', [
        { added: [999], updated: [], removed: [] },
        'local',
      ]);
    });

    // Microtask to flush queueMicrotask setParticipants.
    await flushMicrotasks();

    expect(result.current.participants).toHaveLength(1);
    expect(result.current.participants[0]).toMatchObject({
      userId: 'u2',
      displayName: 'Bob',
      mode: 'editor',
    });

    provider.destroy();
  });

  it('excludes local client from participants', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());

    // Set local state
    provider.awareness.setLocalStateField('user', {
      userId: 'self',
      displayName: 'Me',
      color: '#00f',
      mode: 'editor',
      currentSectionId: null,
      lastSeen: Date.now(),
      idle: false,
    });

    const { result } = renderHook(() =>
      useAwareness(provider, {
        userId: 'self',
        displayName: 'Me',
        color: '#00f',
        mode: 'editor',
      }),
    );

    await flushMicrotasks();

    expect(result.current.participants).toEqual([]);

    provider.destroy();
  });

  it('maps mode "ack" → "reviewer"', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());

    const { result } = renderHook(() =>
      useAwareness(provider, {
        userId: 'u1',
        displayName: 'Alice',
        color: '#f00',
        mode: 'editor',
      }),
    );

    act(() => {
      provider.awareness.states.set(42, {
        user: {
          userId: 'u2',
          displayName: 'Bob',
          color: '#0f0',
          mode: 'ack',
          currentSectionId: null,
          lastSeen: Date.now(),
          idle: false,
        },
      });
      provider.awareness.emit('change', [
        { added: [42], updated: [], removed: [] },
        'local',
      ]);
    });

    await flushMicrotasks();

    expect(result.current.participants[0]?.mode).toBe('reviewer');

    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// The caret and the call identity — the two fields this hook used to discard.
// ---------------------------------------------------------------------------

describe('useAwareness — caret + call identity surfacing', () => {
  /** Awareness state a remote peer would broadcast, caret included. */
  function remoteState(over: Record<string, unknown> = {}) {
    return {
      user: {
        userId: 'u2',
        displayName: 'Bob',
        color: '#0f0',
        mode: 'editor',
        currentSectionId: 'sec-3',
        lastSeen: Date.now(),
        idle: false,
      },
      ...over,
    };
  }

  function mount(provider: GatewayProvider | null) {
    return renderHook(() =>
      useAwareness(provider, {
        userId: 'u1',
        displayName: 'Alice',
        color: '#f00',
        mode: 'editor',
        // Caret churn is coalesced in production; tests want it synchronous.
        cursorCoalesceMs: 0,
      }),
    );
  }

  it('exposes the remote caret on the participant, not just the section', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());
    const { result } = mount(provider);

    const anchor = { type: null, tname: 'section:sec-3', item: null, assoc: -1 };
    const head = { type: null, tname: 'section:sec-3', item: { client: 7, clock: 12 }, assoc: 0 };

    act(() => {
      provider.awareness.states.set(999, remoteState({
        cursor: { anchor, head, sectionId: 'sec-3' },
      }));
      provider.awareness.emit('change', [{ added: [999], updated: [], removed: [] }, 'local']);
    });
    await flushMicrotasks();

    // Exactly the payload the editor published — a future consumer can resolve
    // these relative positions against its own binding.
    expect(result.current.participants[0]?.cursor).toEqual({
      anchor, head, sectionId: 'sec-3',
    });

    provider.destroy();
  });

  it('reports a null caret for a peer with no focused editor', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());
    const { result } = mount(provider);

    act(() => {
      provider.awareness.states.set(999, remoteState({ cursor: null }));
      provider.awareness.emit('change', [{ added: [999], updated: [], removed: [] }, 'local']);
    });
    await flushMicrotasks();

    expect(result.current.participants[0]?.cursor).toBeNull();
    expect(result.current.participants[0]?.call).toBeNull();

    provider.destroy();
  });

  it('tracks caret movement of a peer who is typing', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());
    const { result } = mount(provider);

    act(() => {
      provider.awareness.states.set(999, remoteState({
        cursor: { anchor: 'p1', head: 'p1', sectionId: 'sec-3' },
      }));
      provider.awareness.emit('change', [{ added: [999], updated: [], removed: [] }, 'local']);
    });
    await flushMicrotasks();
    expect(result.current.participants[0]?.cursor?.head).toBe('p1');

    // Nothing structural changed — only the caret. It must still propagate.
    act(() => {
      provider.awareness.states.set(999, remoteState({
        cursor: { anchor: 'p2', head: 'p2', sectionId: 'sec-3' },
      }));
      provider.awareness.emit('change', [{ added: [], updated: [999], removed: [] }, 'local']);
    });
    await flushMicrotasks();
    expect(result.current.participants[0]?.cursor?.head).toBe('p2');

    provider.destroy();
  });

  it('exposes the remote call participant id for correlation', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());
    const { result } = mount(provider);

    act(() => {
      provider.awareness.states.set(999, remoteState({
        call: { participantId: 'lvs-participant-42', sessionId: 'sess-9' },
      }));
      provider.awareness.emit('change', [{ added: [999], updated: [], removed: [] }, 'local']);
    });
    await flushMicrotasks();

    expect(result.current.participants[0]?.call).toEqual({
      participantId: 'lvs-participant-42',
      sessionId: 'sess-9',
    });

    provider.destroy();
  });

  it('publishes the LOCAL call identity from the registry into awareness', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());

    const { rerender, unmount } = mount(provider);
    expect(provider.awareness.getLocalState()?.call ?? null).toBeNull();

    // What VideoCallPanel's one-line `usePublishCallIdentity(...)` does once
    // the join response lands.
    act(() => setCallIdentity({ participantId: 'p-local', sessionId: 's-local' }));
    rerender();

    expect(provider.awareness.getLocalState()?.call).toEqual({
      participantId: 'p-local',
      sessionId: 's-local',
    });

    // Leaving the call clears it — a stale participant id would correlate a
    // presence entry with a call tile that no longer exists.
    act(() => setCallIdentity(null));
    rerender();
    expect(provider.awareness.getLocalState()?.call ?? null).toBeNull();

    // The identity write must never clobber the identity/presence field.
    expect(provider.awareness.getLocalState()?.user).toBeTruthy();

    unmount();
    provider.destroy();
  });

  it('leaves the caret alone when publishing the call identity', async () => {
    const ydoc = new Y.Doc();
    const provider = new GatewayProvider(ydoc, 'doc:test', vi.fn());
    const { rerender, unmount } = mount(provider);

    act(() => {
      provider.awareness.setLocalStateField('cursor', {
        anchor: 'a', head: 'a', sectionId: 'sec-1',
      });
    });
    act(() => setCallIdentity({ participantId: 'p-local', sessionId: 's-local' }));
    rerender();

    expect(provider.awareness.getLocalState()?.cursor).toMatchObject({ sectionId: 'sec-1' });

    unmount();
    provider.destroy();
  });
});
