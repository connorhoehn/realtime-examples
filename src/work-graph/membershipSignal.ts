// NFR #105: a chat membership write signals the Active Now access re-check.
//
// Chat membership is written on the gateway (realtime-modules ChatService →
// chat-members via realtime-modules' DynamoChatMembershipStore), not the
// platform, so the platform's grant signal (NFR #21) never fires for it: a viewer removed from the audience
// conversation kept their stream until the 60 s safety pass. This wrapper
// publishes the same content-free `work-graph.access.changed` signal the
// platform publishes for grants, naming the viewer whose memberships changed.
// Every gateway replica receives it; only the replica holding that viewer's
// streams asks `/authorize` again (`revalidateMatching`), which reads the
// membership row the write just committed. A failed publish is logged and
// never fails the write: the safety pass still catches it.
import type { ChatMember, ChatMembershipStore } from '@connorhoehn/realtime-modules/chat';
import { WORK_GRAPH_ACCESS_CHANGED_TOPIC } from './platformClient';

export interface MembershipAccessSignal {
  viewerId: string;
  reason: 'membership';
  channel: string;
  /** Set when the write removed the member; a re-check that will deny. */
  removed: boolean;
}

export type MembershipSignalPublisher = (topic: string, payload: MembershipAccessSignal) => Promise<unknown>;

export function withMembershipAccessSignal(
  store: ChatMembershipStore,
  publish: MembershipSignalPublisher,
  logger: { warn: (message: string, meta?: Record<string, unknown>) => void } = console,
): ChatMembershipStore {
  const putMember = async (member: ChatMember): Promise<void> => {
    await store.putMember(member);
    const payload: MembershipAccessSignal = {
      viewerId: member.userId,
      reason: 'membership',
      channel: member.channel,
      removed: member.removedAt !== null && member.removedAt !== undefined,
    };
    try {
      await publish(WORK_GRAPH_ACCESS_CHANGED_TOPIC, payload);
    } catch (error) {
      logger.warn('[work-graph] membership access signal not published', {
        channel: member.channel, userId: member.userId, error: (error as Error).message,
      });
    }
  };
  return {
    listMembers: (channel) => store.listMembers(channel),
    getMember: (channel, userId) => store.getMember(channel, userId),
    putMember,
  };
}
