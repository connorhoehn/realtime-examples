// frontend/src/components/doc-editor/explorer/documentAside.ts
//
// The explorer's right-hand column, offered to the page inside it.
//
// The column holds "Activity on this document". A page that wants to put
// something beside itself — the room's conversation, on a diagram that has no
// margin column of its own — should not float it over the canvas when there
// is a column right there. So the explorer exposes the column: a page says
// `occupy(true)` (which makes the column exist even with no activity to show)
// and portals into `host`, above the activity feed. The two stack; the page's
// panel takes the room, the feed keeps its natural height beneath.

import { createContext, useContext } from 'react';

export interface DocumentAsideApi {
  /** The element to portal into, once the column exists. */
  host: HTMLElement | null;
  /** Claim or release the column. Claimed, it renders even with no activity. */
  occupy: (on: boolean) => void;
}

export const DocumentAsideContext = createContext<DocumentAsideApi | null>(null);

/** Null outside the explorer — a bare page has no column to offer. */
export function useDocumentAsideOptional(): DocumentAsideApi | null {
  return useContext(DocumentAsideContext);
}
