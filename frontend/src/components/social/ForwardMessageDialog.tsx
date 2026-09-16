// frontend/src/components/social/ForwardMessageDialog.tsx
//
// "Where should this message go?"
//
// ## Why this is not the New-chat picker, and not a new library primitive
//
// The page has two pickers already and neither one is this:
//
//   * The "+ New chat" picker (`InviteCandidateList` in a Modal) lists
//     PEOPLE. It exists to derive a `chat:dm:` channel out of a set of
//     userIds. A forward can land in #design, which is not a person and has
//     no userId, so half the destinations are unreachable from it.
//   * The anchored `PopoverForm` dialogs (create team, create channel, add
//     people) are FORMS hung off the control that opened them. A forward is
//     started from a message in the middle of a scrolling transcript — the
//     anchor moves out from under the popover as soon as anything arrives —
//     and the choice is a list, not fields.
//
// What a forward needs is the list of conversations you are already in, which
// is the thing the rail is: `ConversationList`, with channels and direct
// messages in their own sections, already knowing how a channel identifies
// itself (a #, its own name) versus how a DM does (a face, a person). Handed
// no row-menu handlers it is exactly a pick-one list. So this is a
// composition of `Modal` + `SearchInput` + `ConversationList` + `EmptyState`
// — the same four pieces `ShareDocumentPicker` is built from, which is the
// established shape in this app for "pick a destination" — and there is no
// missing primitive to ship.
//
// ## Why the destinations are exactly the rail's conversations
//
// Not politeness — the gateway. `ChatService.handleSendMessage` runs
// `_checkMembership` and refuses a send into a channel whose membership rows
// do not include the sender (`CHAT_NOT_A_MEMBER`), and `handleJoinChannel`
// refuses the join before that (`AUTHZ_CHANNEL_DENIED`). Offering somewhere
// you cannot post would be a list of buttons that fail. The rail's index is
// the client's best account of where you CAN post, so that is the list.
//
// ## Why the origin is named on the dialog
//
// A forward can move words out of a private channel into an open one and
// every server-side check still passes, because the forwarder is a member of
// both. That is a human decision, the same one Teams leaves to the sender —
// but it should not be made blind. The dialog says what is being moved and
// where it came from, and the posted message stamps its origin in its own
// text, so the decision is visible at both ends instead of silent.

import { useMemo, useState } from 'react';
import {
  Banner,
  ConversationList,
  EmptyState,
  Modal,
  QuoteBlock,
  SearchInput,
  type ConversationItem,
} from '@connorhoehn/ui-components';

export interface ForwardMessageDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Every conversation the forwarder is in — the rail's own rows. The
   * conversation the message is being forwarded FROM is filtered out here
   * rather than by the caller: forwarding a message into the thread it is
   * already in is a no-op that reads as a bug.
   */
  destinations: readonly ConversationItem[];
  /** The channel the message came from, so it can be dropped from the list. */
  originChannel?: string | null;
  /** How that conversation calls itself, for the dialog's own sentence. */
  originLabel?: string;
  /** The id of the message being moved — QuoteBlock keys its row on it. */
  messageId?: string;
  /** What is being moved, so the sender can see they picked the right one. */
  preview?: string;
  /** Who wrote it. Named because the whole point of a forward is keeping this. */
  author?: string;
  /** The chosen destination's channel. The caller posts. */
  onPick: (channel: string) => void;
  /** True while a forward is in flight — the list stops taking clicks. */
  forwarding?: boolean;
  /** A failure from the last attempt, shown in place rather than as a toast. */
  error?: string | null;
  'data-testid'?: string;
}

export function ForwardMessageDialog({
  open,
  onClose,
  destinations,
  originChannel,
  originLabel,
  messageId = '',
  preview,
  author,
  onPick,
  forwarding = false,
  error = null,
  'data-testid': testId = 'forward-message',
}: ForwardMessageDialogProps) {
  const [query, setQuery] = useState('');

  const candidates = useMemo(
    () => destinations.filter((d) => d.channel !== originChannel),
    [destinations, originChannel],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((d) => {
      const name = d.name ?? '';
      // A DM has no name of its own — it is called after whoever is in it.
      const peers = d.peers.map((p) => p.displayName).join(' ');
      return `${name} ${peers} ${d.channel}`.toLowerCase().includes(q);
    });
  }, [candidates, query]);

  // Three empty states, and they are different problems. "You are only in one
  // conversation" is not "nothing matches zzz", and the list's own empty
  // label can only tell the first story.
  const nowhereToSend = candidates.length === 0;
  const nothingMatched = !nowhereToSend && filtered.length === 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth={520}
      title="Forward to"
      backdropTestId={`${testId}-backdrop`}
    >
      <div className="flex min-h-0 flex-col gap-2" data-testid={testId}>
        {/* What is being moved, said before where it is going. Without it the
            dialog is a list of rooms with no indication of which message the
            click three seconds ago landed on. */}
        {preview && (
          <QuoteBlock
            // No `onJump`: the original is right behind this dialog and a jump
            // would close nothing and go nowhere. The block reads as what it
            // is here — a record of which message was picked.
            quote={{ messageId, author: author ?? 'Unknown', text: preview }}
            data-testid={`${testId}-preview`}
          />
        )}
        {/* Said plainly: this carries the origin with it. The sender is the
            only check on a private room's words reaching a wider one, so the
            fact has to be in front of them at the moment they choose. */}
        {originLabel && (
          <p className="m-0 text-xs text-text-tertiary" data-testid={`${testId}-origin`}>
            It will be posted with a note that it came from {originLabel}.
          </p>
        )}
        {error && <Banner variant="warning" data-testid={`${testId}-error`}>{error}</Banner>}
        {!nowhereToSend && (
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Find a conversation…"
            aria-label="Find a conversation to forward to"
          />
        )}
        {nowhereToSend ? (
          <EmptyState
            icon="💬"
            title="Nowhere to send it"
            description="You are not in another conversation yet. Start one and it will show up here."
            testId={`${testId}-empty`}
          />
        ) : nothingMatched ? (
          <EmptyState
            icon="🔍"
            title={`Nothing matches “${query.trim()}”`}
            description="Try part of a channel or a person's name."
            testId={`${testId}-no-match`}
          />
        ) : (
          <ConversationList
            className="max-h-80 overflow-y-auto"
            items={[...filtered]}
            // Channels and people in their own sections. They are different
            // kinds of destination and the eye looks for them in different
            // places — the same reason the rail groups them.
            grouped
            // No row menu, no new-chat row, no pin or mute: every one of those
            // would act on the conversation rather than pick it, inside a
            // dialog whose only job is to pick one.
            onSelect={forwarding ? () => {} : onPick}
            emptyLabel="No conversations"
            data-testid={`${testId}-list`}
          />
        )}
      </div>
    </Modal>
  );
}

export default ForwardMessageDialog;
