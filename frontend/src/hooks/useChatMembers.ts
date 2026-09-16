// Who is in a conversation, from the gateway — and the two things a person
// can do about it: add people (with the Teams history choice) and remove.
//
// The gateway owns membership (realtime-modules ChatService: `members`,
// `addMembers`, `removeMember`, `membersUpdated`) because it is what gates
// joins and replays history; this hook is the app's window onto that over
// the app's own socket, the same way useChat wraps the library's chat.
//
// `open` is the legacy/open channel: no membership rows, everyone may read
// and write, and nobody is "not in this chat" until the first add closes it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWebSocketContextOptional } from '../contexts/WebSocketContext';

export interface ChatMemberRow {
  userId: string;
  role: 'owner' | 'member';
  addedBy?: string;
  addedAt?: string;
  /** ISO: the earliest message this member may read; null = everything. */
  historyFrom?: string | null;
}

export interface MembershipHistoryChoice {
  mode: 'none' | 'days' | 'all';
  days?: number;
}

export interface ChatMembership {
  channel: string | null;
  members: readonly ChatMemberRow[];
  /** Ids of current members; null on an open channel (everyone) or before the first answer. */
  memberIds: ReadonlySet<string> | null;
  open: boolean;
  loading: boolean;
  isMember: (userId: string) => boolean;
  /** The gateway told this connection it was removed from the channel: drop the thread, say so. */
  removed: boolean;
  addMembers: (userIds: string[], history: MembershipHistoryChoice, names?: Record<string, string>) => Promise<void>;
  removeMember: (userId: string, name?: string) => Promise<void>;
  refresh: () => void;
}

interface MembersFrame {
  type?: string;
  service?: string;
  action?: string;
  channel?: string;
  open?: boolean;
  members?: ChatMemberRow[];
  error?: { code?: string; message?: string };
}

const REPLY_TIMEOUT_MS = 8000;

/** The parts of a DM channel id: `chat:dm:a:b` → [a, b]. Empty for anything else. */
export function dmMemberIds(channel: string): string[] {
  if (!channel.startsWith('chat:dm:')) return [];
  return channel.slice('chat:dm:'.length).split(':').filter(Boolean);
}

export function useChatMembers(channel: string | null): ChatMembership {
  const socket = useWebSocketContextOptional();
  const [state, setState] = useState<{ channel: string | null; members: ChatMemberRow[]; open: boolean; loaded: boolean }>({ channel, members: [], open: true, loaded: false });
  const [removedOn, setRemovedOn] = useState<string | null>(null);
  const pending = useRef<Array<{ resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>>([]);

  const settle = useCallback((err?: Error) => {
    const waiting = pending.current;
    pending.current = [];
    for (const w of waiting) {
      clearTimeout(w.timer);
      if (err) w.reject(err); else w.resolve();
    }
  }, []);

  // The context value is rebuilt on the provider's renders; keying the
  // subscription on it tore the listener down mid-request and rejected the
  // add with "Left the conversation". Only the channel (and whether there is
  // a socket at all) restarts it.
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const hasSocket = !!socket;

  const ask = useCallback(() => {
    const s = socketRef.current;
    if (!s || !channel) return;
    s.sendMessage({ service: 'chat', action: 'members', channel });
  }, [channel]);

  useEffect(() => {
    // Same object back when nothing changed, so mounting costs no extra render.
    setState((prev) => (prev.channel === channel && !prev.loaded && prev.members.length === 0 && prev.open ? prev : { channel, members: [], open: true, loaded: false }));
    const s = socketRef.current;
    if (!hasSocket || !s || !channel) return;
    const off = s.onMessage((raw: unknown) => {
      const f = raw as MembersFrame;
      if (f.channel !== channel) return;
      // The gateway's refusal: `{type:'error', service:'chat', error:{code,message}}`.
      if (f.type === 'error' && f.service === 'chat') {
        if (pending.current.length > 0) settle(new Error(f.error?.message ?? f.error?.code ?? 'The gateway refused'));
        return;
      }
      if ((f.type ?? f.service) !== 'chat') return;
      if (f.action === 'removed') { setRemovedOn(channel); return; }
      if (f.action === 'members' || f.action === 'membersUpdated') {
        setState({ channel, members: Array.isArray(f.members) ? f.members : [], open: f.open === true, loaded: true });
        if (f.action === 'membersUpdated') settle();
      }
    });
    ask();
    return () => { off(); settle(new Error('Left the conversation')); };
  }, [hasSocket, channel, ask, settle]);

  const waitForUpdate = useCallback(() => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.current = pending.current.filter((w) => w.timer !== timer);
      reject(new Error('The gateway did not answer'));
    }, REPLY_TIMEOUT_MS);
    pending.current.push({ resolve, reject, timer });
  }), []);

  /** `names`: display names for the system line ("Eve added Carol"), from the directory the host has. */
  const addMembers = useCallback(async (userIds: string[], history: MembershipHistoryChoice, names?: Record<string, string>) => {
    const s = socketRef.current;
    if (!s || !channel) throw new Error('Not connected');
    if (userIds.length === 0) return;
    const done = waitForUpdate();
    s.sendMessage({ service: 'chat', action: 'addMembers', channel, userIds, history, ...(names ? { names } : {}) });
    await done;
  }, [channel, waitForUpdate]);

  const removeMember = useCallback(async (userId: string, name?: string) => {
    const s = socketRef.current;
    if (!s || !channel) throw new Error('Not connected');
    const done = waitForUpdate();
    s.sendMessage({ service: 'chat', action: 'removeMember', channel, userId, ...(name ? { name } : {}) });
    await done;
  }, [channel, waitForUpdate]);

  const memberIds = useMemo<ReadonlySet<string> | null>(() => {
    if (!channel) return null;
    if (state.loaded && !state.open) return new Set(state.members.map((m) => m.userId));
    // A DM's members are in its name, answer or no answer.
    const dm = dmMemberIds(channel);
    return dm.length > 0 ? new Set(dm) : null;
  }, [channel, state]);

  const isMember = useCallback((userId: string) => memberIds === null || memberIds.has(userId), [memberIds]);

  return {
    channel,
    members: state.members,
    memberIds,
    open: state.open,
    loading: !!channel && !state.loaded,
    isMember,
    removed: removedOn !== null && removedOn === channel,
    addMembers,
    removeMember,
    refresh: ask,
  };
}

export default useChatMembers;
