// frontend/src/components/social/ForwardMessageDialog.tsx
//
// "Where should this message go?"
//
// ## Why this is a popover at the Forward button
//
// It was a centred 520px card over a dimmed page, and picking a destination is
// not that size of decision. It is started from one button on one message's
// hover bar, so the choice belongs next to the words it is about — the same
// move "Create a channel", "Create a team", "Add people" and "New chat" all
// made, for the same reason: a small act should not feel like leaving the
// room.
//
// An earlier version of this file argued the opposite — that a transcript
// scrolls and the anchor would slide out from under the popover as soon as
// anything arrived. That turned out to be a property of the anchor, not of
// the idea: `InlinePopover` recomputes its position on every scroll (captured,
// so the transcript's own scroller counts) and on resize, so the panel travels
// with the message it was opened from and leaves with it.
//
// ## Why this is not the New-chat picker, and not a new library primitive
//
// The "+ New chat" picker (`InviteCandidateList`) lists PEOPLE. It exists to
// derive a `chat:dm:` channel out of a set of userIds. A forward can land in
// #design, which is not a person and has no userId, so half the destinations
// are unreachable from it.
//
// What a forward needs is the list of conversations you are already in, which
// is the thing the rail is: `ConversationList`, with channels and direct
// messages in their own sections, already knowing how a channel identifies
// itself (a #, its own name) versus how a DM does (a face, a person). Handed
// no row-menu handlers it is exactly a pick-one list. So this is a composition
// of `PopoverForm` + `SearchInput` + `ConversationList` + `EmptyState`, and
// there is no missing primitive to ship.
//
// ## Why there is no confirm button
//
// The rows ARE the commit — clicking #platform forwards to #platform. So the
// shell's footer is passed `submitSlot={false}` and keeps only Cancel. A
// second, redundant confirm would have nothing to act on.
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

import { useMemo, useState, type RefObject } from 'react';
import {
  ChatIcon,
  EmptyState,
  PopoverForm,
  SearchIcon,
  SearchInput,
  type InlinePopoverPlacement,
} from '@connorhoehn/ui-components/shared';
import {
  ConversationList,
  QuoteBlock,
  type ConversationItem,
} from '@connorhoehn/ui-components/social';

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
  /** The Forward button this was opened from. Without one it centres — the fallback, not the intent. */
  anchor?: RefObject<HTMLElement | null> | null;
  placement?: InlinePopoverPlacement;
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
  anchor,
  // The action bar hangs at the RIGHT edge of a message row, so a 380px panel
  // hung from its left corner would run off the transcript. `bottom-end` pins
  // the panel's right edge to the button's instead, and it opens inward.
  placement = 'bottom-end',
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
    <PopoverForm
      open={open}
      anchor={anchor}
      placement={placement}
      title="Forward to"
      busy={forwarding}
      error={error}
      // The rows are the commit; see the header. `onSubmit` is unreachable —
      // the only form control is the search box, and Enter there filters.
      submitSlot={false}
      onSubmit={() => {}}
      onClose={onClose}
      width="lg"
      data-testid={testId}
    >
      {/* What is being moved, said before where it is going. Without it the
          dialog is a list of rooms with no indication of which message the
          click three seconds ago landed on. */}
      {preview && (
        <QuoteBlock
          // No `onJump`: the original is right behind this popover and a jump
          // would close nothing and go nowhere. The block reads as what it
          // is here — a record of which message was picked.
          quote={{ messageId, author: author ?? 'Unknown', text: preview }}
          data-testid={`${testId}-preview`}
        />
      )}
      {/* Said plainly: this carries the origin with it. The sender is the
          only check on a private room's words reaching a wider one, so the
          fact has to be in front of them at the moment they choose. It stays
          a full sentence at 380px: naming the room in the header instead would
          say where the message is FROM without saying that the destination
          will be told, which is the part that matters. */}
      {originLabel && (
        <p className="m-0 text-[11px] leading-tight text-text-tertiary" data-testid={`${testId}-origin`}>
          It will be posted with a note that it came from {originLabel}.
        </p>
      )}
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
          // Drawn, not 💬. A colour emoji ignores `currentColor`, so it stayed
          // bright on chrome that had gone muted — and its shape is whatever
          // the platform's font says rather than this design's.
          icon={<ChatIcon size={24} />}
          // `sm`: the default block reserves 220px and a 52px glyph, which is
          // most of a popover's height spent saying there is nothing in it.
          size="sm"
          title="Nowhere to send it"
          description="You are not in another conversation yet. Start one and it will show up here."
          testId={`${testId}-empty`}
        />
      ) : nothingMatched ? (
        <EmptyState
          icon={<SearchIcon size={24} />}
          size="sm"
          title={`Nothing matches “${query.trim()}”`}
          description="Try part of a channel or a person's name."
          testId={`${testId}-no-match`}
        />
      ) : (
        <ConversationList
          // Capped and scrolled: the index is as long as it is, and a popover
          // that grows past the viewport has no anchor left to point at. The
          // search above it is the real answer to a long list.
          className="-mx-1 max-h-[min(16rem,40vh)] overflow-y-auto px-1"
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
    </PopoverForm>
  );
}

export default ForwardMessageDialog;
