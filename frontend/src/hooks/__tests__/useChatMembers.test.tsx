import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { dmMemberIds, useChatMembers } from '../useChatMembers';

const socket = {
  sent: [] as Record<string, unknown>[],
  listeners: new Set<(m: unknown) => void>(),
  sendMessage(m: Record<string, unknown>) { socket.sent.push(m); },
  onMessage(fn: (m: unknown) => void) { socket.listeners.add(fn); return () => { socket.listeners.delete(fn); }; },
};
vi.mock('../../contexts/WebSocketContext', () => ({ useWebSocketContextOptional: () => socket }));

function harness() {
  socket.sent = [];
  socket.listeners.clear();
  const wrapper = ({ children }: { children: ReactNode }) => <>{children}</>;
  const emit = (m: unknown) => { for (const l of socket.listeners) l(m); };
  return { sent: socket.sent, wrapper, emit };
}

describe('useChatMembers', () => {
  it('asks the gateway on mount and reads the answer', () => {
    const h = harness();
    const { result } = renderHook(() => useChatMembers('room:design'), { wrapper: h.wrapper });
    expect(h.sent[0]).toEqual({ service: 'chat', action: 'members', channel: 'room:design' });
    expect(result.current.loading).toBe(true);
    act(() => h.emit({ type: 'chat', action: 'members', channel: 'room:design', open: false, members: [{ userId: 'eve', role: 'owner' }] }));
    expect(result.current.open).toBe(false);
    expect(result.current.memberIds).toEqual(new Set(['eve']));
    expect(result.current.isMember('bob')).toBe(false);
  });

  it('an open channel has everyone as a member', () => {
    const h = harness();
    const { result } = renderHook(() => useChatMembers('general'), { wrapper: h.wrapper });
    act(() => h.emit({ type: 'chat', action: 'members', channel: 'general', open: true, members: [] }));
    expect(result.current.memberIds).toBeNull();
    expect(result.current.isMember('anyone')).toBe(true);
  });

  it('addMembers resolves on membersUpdated and rejects on error', async () => {
    const h = harness();
    const { result } = renderHook(() => useChatMembers('room:design'), { wrapper: h.wrapper });
    let p!: Promise<void>;
    act(() => { p = result.current.addMembers(['bob'], { mode: 'days', days: 7 }); });
    expect(h.sent[1]).toEqual({ service: 'chat', action: 'addMembers', channel: 'room:design', userIds: ['bob'], history: { mode: 'days', days: 7 } });
    act(() => h.emit({ type: 'chat', action: 'membersUpdated', channel: 'room:design', open: false, members: [{ userId: 'eve', role: 'owner' }, { userId: 'bob', role: 'member' }] }));
    await expect(p).resolves.toBeUndefined();
    expect(result.current.members.map((m) => m.userId)).toEqual(['eve', 'bob']);

    let q!: Promise<void>;
    act(() => { q = result.current.removeMember('bob'); });
    act(() => h.emit({ type: 'error', service: 'chat', channel: 'room:design', error: { code: 'forbidden', message: 'Only an owner may remove' } }));
    await expect(q).rejects.toThrow(/Only an owner/);
  });

  it('knows a DM by its name', () => {
    expect(dmMemberIds('chat:dm:dev-bob:dev-carol')).toEqual(['dev-bob', 'dev-carol']);
    expect(dmMemberIds('room:x')).toEqual([]);
  });
});

describe('useChatMembers removed', () => {
  it('flags the channel the gateway removed this connection from', () => {
    const h = harness();
    const { result } = renderHook(() => useChatMembers('room:design'), { wrapper: h.wrapper });
    expect(result.current.removed).toBe(false);
    act(() => h.emit({ type: 'chat', action: 'removed', channel: 'room:design', byUserId: 'eve', timestamp: 'now' }));
    expect(result.current.removed).toBe(true);
  });
});
