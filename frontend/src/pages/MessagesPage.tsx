// MessagesPage — person-to-person DM chat (2026-08-25 wave).
//
// Left: the user's conversation threads (gateway chat-conversations
// index) with unread badges driven by the DM chat notifications the
// gateway now emits. Right: the selected thread on a live gateway chat
// channel (`chat:dm:<sorted userIds>`, membership-enforced server-side).
// "+ New chat" opens the presence-aware people picker; picking someone
// derives the deterministic channel and opens it immediately — the
// thread materializes in the index on the first message.
//
// All chrome is ui-components composites (ConversationList,
// InviteCandidateList, ChatPanel, Modal-hosted picker); this page only
// joins data sources.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatPanel, ConversationList, type ConversationItem } from '@connorhoehn/ui-components';
import { InviteCandidateList, Modal } from '@connorhoehn/ui-components';
import { useGateway, useNotifications } from '@connorhoehn/realtime-modules/client';
import type { GatewayMessage } from '../types/gateway';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { useConversations } from '../hooks/useConversations';
import { useChat } from '../hooks/useChat';
import { dmChatChannelFor, dmChannelMembers } from '../lib/dmChannel';
import type { ConnectionState } from '../types/gateway';

export function MessagesPage() {
  const identity = useIdentityContext();
  const gateway = useGateway();
  const people = usePeopleDirectory();
  const { conversations, refresh } = useConversations(identity.idToken);
  const { notifications, markAsRead } = useNotifications();

  const [activeChannel, setActiveChannel] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const peopleById = useMemo(() => {
    const m = new Map(people.map((p) => [p.userId, p]));
    return m;
  }, [people]);

  // Unread chat notifications, grouped by channel.
  const unreadByChannel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notifications) {
      if (n.read || (n.type as string) !== 'chat') continue;
      const ch = (n.channel as string | undefined)
        ?? ((n.payload as { channel?: string } | undefined)?.channel);
      if (!ch) continue;
      counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    return counts;
  }, [notifications]);

  // Conversation rows for the list — index rows joined with the people
  // directory, plus a synthetic row for a just-started thread that has
  // no messages (and so no index row) yet.
  const items = useMemo<ConversationItem[]>(() => {
    const toItem = (channel: string, peers: string[], preview?: string, at?: string): ConversationItem => ({
      channel,
      peers: peers
        .filter((id) => id !== identity.userId)
        .map((id) => {
          const p = peopleById.get(id);
          return {
            userId: id,
            displayName: p?.displayName ?? id,
            avatarUrl: p?.avatarUrl,
            color: p?.color,
            online: p?.online,
          };
        }),
      lastMessagePreview: preview,
      lastMessageAt: at,
      unreadCount: unreadByChannel.get(channel) ?? 0,
    });
    const rows = conversations.map((c) =>
      toItem(c.channel, c.peers, c.lastMessagePreview, c.lastMessageAt));
    if (activeChannel && !rows.some((r) => r.channel === activeChannel)) {
      const members = dmChannelMembers(activeChannel) ?? [];
      rows.unshift(toItem(activeChannel, members));
    }
    return rows;
  }, [conversations, activeChannel, peopleById, unreadByChannel, identity.userId]);

  // Live chat on the selected channel via the app adapter (join +
  // history + reconnect re-join + sender metadata).
  const onMessage = useCallback(
    (handler: (msg: GatewayMessage) => void) => gateway.onMessage(handler as never),
    [gateway],
  );
  const chat = useChat({
    sendMessage: gateway.send as (msg: Record<string, unknown>) => void,
    onMessage,
    currentChannel: activeChannel ?? '',
    connectionState: gateway.connectionState as ConnectionState,
    displayName: identity.displayName,
  });

  // Selecting a thread clears its unread notifications.
  const handleSelect = useCallback((channel: string) => {
    setActiveChannel(channel);
    for (const n of notifications) {
      const ch = (n.channel as string | undefined)
        ?? ((n.payload as { channel?: string } | undefined)?.channel);
      if (!n.read && (n.type as string) === 'chat' && ch === channel) markAsRead(n.id);
    }
  }, [notifications, markAsRead]);

  const handlePick = useCallback(async (userId: string) => {
    setPickerOpen(false);
    const channel = await dmChatChannelFor([identity.userId, userId]);
    handleSelect(channel);
  }, [identity.userId, handleSelect]);

  // The index row appears server-side on the first send — refresh the
  // list shortly after our own sends so a new thread materializes.
  const sendAndRefresh = useCallback((content: string) => {
    chat.send(content);
    window.setTimeout(refresh, 800);
  }, [chat, refresh]);

  // A chat notification for some other thread means new activity — bump
  // the list so previews/ordering stay fresh without waiting for the poll.
  const lastNotifCount = useRef(0);
  useEffect(() => {
    const chatNotifs = notifications.filter((n) => (n.type as string) === 'chat').length;
    if (chatNotifs > lastNotifCount.current) refresh();
    lastNotifCount.current = chatNotifs;
  }, [notifications, refresh]);

  const activePeers = useMemo(() => {
    const row = items.find((r) => r.channel === activeChannel);
    return row?.peers ?? [];
  }, [items, activeChannel]);

  const pickerCandidates = useMemo(
    () => people.map((p) => ({
      userId: p.userId,
      name: p.displayName,
      avatarUrl: p.avatarUrl,
      color: p.color,
      online: p.online,
      lastSeenLabel: p.lastSeenLabel,
    })),
    [people],
  );

  return (
    <div className="flex h-full min-h-0" data-testid="messages-page">
      <aside className="flex w-80 shrink-0 flex-col border-r border-border bg-surface">
        <ConversationList
          items={items}
          activeChannel={activeChannel}
          onSelect={handleSelect}
          onNewChat={() => setPickerOpen(true)}
          className="min-h-0 flex-1 overflow-y-auto p-2"
          data-testid="dm-conversation-list"
        />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        {activeChannel ? (
          <>
            <header className="border-b border-border bg-surface px-4 py-3">
              <h2 className="m-0 text-sm font-semibold text-text-primary" data-testid="dm-thread-title">
                {activePeers.map((p) => p.displayName).join(', ') || 'Conversation'}
              </h2>
            </header>
            <div className="min-h-0 flex-1" data-testid="dm-chat-panel">
              <ChatPanel messages={chat.messages} onSend={sendAndRefresh} />
            </div>
          </>
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center gap-2 text-text-tertiary"
            data-testid="dm-empty-state"
          >
            <span className="text-3xl" aria-hidden>💬</span>
            <p className="m-0 text-sm">Pick a conversation, or start a new one.</p>
          </div>
        )}
      </section>

      <Modal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="New chat"
      >
        <InviteCandidateList
          candidates={pickerCandidates}
          onInvite={() => { /* single mode — unused */ }}
          selectMode="single"
          onPick={(userId) => { void handlePick(userId); }}
          searchable
          grouped
          resetKey={pickerOpen}
          data-testid="dm-people-picker"
        />
      </Modal>
    </div>
  );
}

export default MessagesPage;
