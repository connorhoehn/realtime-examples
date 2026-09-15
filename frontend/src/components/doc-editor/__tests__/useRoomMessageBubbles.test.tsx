// What is pinned: history is history whenever it arrives (the backlog lands
// after the join, older than the moment listening began); news is what
// others say after that; own messages never are; disabling forgets the
// bubbles; no channel joins nothing.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ChatMessage } from '../../../hooks/useChat';

const chatState = vi.hoisted(() => ({ messages: [] as ChatMessage[], channels: [] as string[] }));
vi.mock('../../../hooks/useChat', () => ({
  useChat: (opts: { currentChannel: string }) => {
    chatState.channels.push(opts.currentChannel);
    return { messages: chatState.messages, send: vi.fn(), loadHistory: vi.fn(), pendingCount: 0 };
  },
}));

import { useRoomMessageBubbles } from '../useRoomMessageBubbles';

const msg = (id: string, userId: string, content: string, when: 'old' | 'now' = 'now'): ChatMessage => ({
  id, userId, clientId: `c-${userId}`, content,
  timestamp: when === 'old' ? '2026-09-14T12:00:00Z' : new Date(Date.now() + 500).toISOString(),
  displayName: userId === 'me' ? 'Me' : 'Ada',
});
const base = { ws: { sendMessage: vi.fn(), connectionState: 'connected' as const }, onMessage: () => () => {}, userId: 'me', displayName: 'Me', roomLabel: 'design' };

beforeEach(() => { chatState.messages = []; chatState.channels = []; });

describe('useRoomMessageBubbles', () => {
  it('history is history whenever it arrives; news is what others say after listening began', () => {
    const { result, rerender } = renderHook(() => useRoomMessageBubbles({ ...base, channel: 'room:design', enabled: true }));
    expect(result.current.bubbles).toEqual([]);
    chatState.messages = [msg('1', 'ada', 'old', 'old')];
    rerender();
    expect(result.current.bubbles).toEqual([]);
    chatState.messages = [...chatState.messages, msg('2', 'ada', 'hello?'), msg('3', 'me', 'mine')];
    rerender();
    expect(result.current.bubbles.map((b) => [b.id, b.author, b.text, b.channelLabel])).toEqual([['2', 'Ada', 'hello?', '#design']]);
    act(() => result.current.dismiss('2'));
    expect(result.current.bubbles).toEqual([]);
  });

  it('joins nothing without a channel or while disabled, and forgets bubbles when disabled', () => {
    const { result, rerender } = renderHook(({ enabled }) => useRoomMessageBubbles({ ...base, channel: 'room:design', enabled }), { initialProps: { enabled: true } });
    chatState.messages = [msg('9', 'ada', 'news')];
    rerender({ enabled: true });
    expect(result.current.bubbles).toHaveLength(1);
    rerender({ enabled: false });
    expect(result.current.bubbles).toEqual([]);
    expect(chatState.channels.at(-1)).toBe('');
  });
});
