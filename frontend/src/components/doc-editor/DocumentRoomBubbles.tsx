// frontend/src/components/doc-editor/DocumentRoomBubbles.tsx
//
// The room's new messages as bubbles, mounted ONLY while the conversation
// panel is off screen and the document has a room. A component rather than
// a hook on the page so the channel is joined for exactly that window: the
// page in every other state — no room, panel open, embedded — never
// subscribes, and a test of the page in those states never has to know
// this exists.

import { ChatBubbleStack } from '@connorhoehn/ui-components/social';
import { useRoomMessageBubbles, type RoomMessageBubblesOptions } from './useRoomMessageBubbles';

export interface DocumentRoomBubblesProps extends Omit<RoomMessageBubblesOptions, 'enabled' | 'channel'> {
  channel: string;
  /** A bubble was pressed: open the conversation. */
  onOpen: () => void;
}

export default function DocumentRoomBubbles({ channel, onOpen, ...rest }: DocumentRoomBubblesProps) {
  const bubbles = useRoomMessageBubbles({ ...rest, channel, enabled: true });
  return (
    <ChatBubbleStack
      bubbles={bubbles.bubbles}
      onOpen={() => { bubbles.dismissAll(); onOpen(); }}
      onDismiss={bubbles.dismiss}
      data-testid="document-room-bubbles"
    />
  );
}
