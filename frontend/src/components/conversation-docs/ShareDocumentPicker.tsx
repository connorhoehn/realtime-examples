// frontend/src/components/conversation-docs/ShareDocumentPicker.tsx
//
// "Put a document into this conversation."
//
// The document editor has been able to send a page to a conversation for a
// while (DocumentEditorPage's ⋯ menu, with a destination list). The
// conversation could not do the reverse: from a thread, the only document
// action was "New document", so referring to a page that already existed meant
// leaving the conversation, finding the page, opening its menu, and picking the
// conversation you had just come from out of a list. Two surfaces are connected
// when the traffic runs both ways.
//
// Everything here is a ui-components composite. The list is
// `ChannelDocumentsPanel` — the same component the conversation's Documents tab
// renders, so a document looks the same in the picker as it will in the thread
// it lands in, including "2 editing" — and the shell is `Modal` + `SearchInput`
// + `EmptyState` — `PopoverForm` now, not `Modal`: picking a document to put in
// a thread is a small act taken from a button in that thread's composer, and it
// has no business dimming the conversation you are choosing a destination for.
// Same move, same reasoning, as the Forward picker it was modelled on.

import { useMemo, useState } from 'react';
import { ChannelDocumentsPanel } from '@connorhoehn/ui-components/social';
import {
  DocumentIcon,
  EmptyState,
  PopoverForm,
  SearchIcon,
  SearchInput,
} from '@connorhoehn/ui-components/shared';
import type { ChannelDocumentItem } from '@connorhoehn/ui-components/social';
import type { RefObject } from 'react';

export interface ShareDocumentPickerProps {
  open: boolean;
  onClose: () => void;
  /** Every document the sharer can see, already shaped for the panel. */
  documents: readonly ChannelDocumentItem[];
  /** What this conversation is called, for the dialog's own sentence. */
  conversationName?: string;
  /** Called with the chosen document's id. The caller posts the card. */
  onPick: (documentId: string) => void;
  /** True while a share is in flight — the list stops taking clicks. */
  sharing?: boolean;
  /** The composer button that opened it. Without one the shell centres. */
  anchor?: RefObject<HTMLElement | null> | null;
  'data-testid'?: string;
}

export function ShareDocumentPicker({
  open,
  onClose,
  documents,
  conversationName,
  onPick,
  sharing = false,
  anchor,
  'data-testid': testId = 'share-document-picker',
}: ShareDocumentPickerProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((d) => (d.title || 'Untitled').toLowerCase().includes(q));
  }, [documents, query]);

  // Three empty states, and they are not the same sentence. "You have no
  // documents" is a different problem from "none of them match zzz", and the
  // panel's own empty state ("No documents yet") can only tell the first
  // story — shown after a search it would be a straight lie about the
  // library.
  const nothingAtAll = documents.length === 0;
  const nothingMatched = !nothingAtAll && filtered.length === 0;

  return (
    <PopoverForm
      open={open}
      anchor={anchor}
      // The trigger sits in the composer at the foot of the thread, so this
      // opens downward into no room at all — InlinePopover clamps it back
      // into the viewport, which lands it above the button.
      placement="bottom-start"
      title="Share a document"
      subtitle={conversationName ? `into ${conversationName}` : 'into this conversation'}
      // The rows ARE the commit — clicking a document shares it — so a confirm
      // button beside them would have no state to act on.
      submitSlot={false}
      onSubmit={() => {}}
      onClose={onClose}
      width="lg"
      data-testid={testId}
    >
      <div className="flex min-h-0 flex-col gap-2">
        {!nothingAtAll && (
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Find a document…"
            aria-label="Find a document to share"
          />
        )}
        {nothingAtAll ? (
          <EmptyState
            icon={<DocumentIcon size={28} />}
            size="sm"
            title="No documents yet"
            description="Start one with “New document in this conversation” and it will stay with this thread."
            testId={`${testId}-empty`}
          />
        ) : nothingMatched ? (
          <EmptyState
            icon={<SearchIcon size={28} />}
            size="sm"
            title={`Nothing matches “${query.trim()}”`}
            description="Try part of the title."
            testId={`${testId}-no-match`}
          />
        ) : (
          <ChannelDocumentsPanel
            className="max-h-[min(16rem,40vh)]"
            documents={filtered}
            // The panel's row action is its jump affordance; here jumping means
            // putting the document in the thread. No `onCreate`: creating from
            // inside a "pick one" dialog is a second, different intent, and the
            // Documents tab already offers it.
            onOpen={sharing ? undefined : onPick}
            data-testid={`${testId}-list`}
          />
        )}
      </div>
    </PopoverForm>
  );
}

export default ShareDocumentPicker;
