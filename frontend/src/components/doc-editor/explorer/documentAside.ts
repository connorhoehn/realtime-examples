// frontend/src/components/doc-editor/explorer/documentAside.ts
//
// The explorer's right-hand column, offered to the page inside it.
//
// The column is a ContextColumn: collapsed to a strip, open, or wide. It
// holds what is ABOUT the document — the room's conversation, the activity
// feed. The page inside registers the panels it can show there (so the
// collapsed strip has an icon to press, with a count) and portals a panel's
// content into `host` while it is open. The explorer owns the column's state
// and remembers it; the page owns whether its panel is showing.

import { createContext, useContext, type ReactNode } from 'react';

export interface DocumentAsidePanel {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  /**
   * `bare`: the column draws no tab row for this panel — its content brings
   * its own header and close (the call drawers). Default `tabs`.
   */
  chrome?: 'tabs' | 'bare';
  /** The open column's width while this panel shows: the call drawers' 380 / 400 px. */
  width?: 'default' | 'drawer' | 'drawer-wide';
  /** Chosen on the strip or the tab: the page should show this panel. */
  onOpen?: () => void;
}

export interface DocumentAsideApi {
  /**
   * The element to portal the page's panel content into — present only
   * while the column is open AND the page's panel is the active tab. Null
   * otherwise: nowhere to show.
   */
  host: HTMLElement | null;
  /**
   * The same, for ANY page panel by id — a document can register more than
   * one (the conversation, its suggestions). `host` is `hosts.conversation`.
   */
  hosts: Readonly<Record<string, HTMLElement | null>>;
  /** True while the column is a strip. */
  collapsed: boolean;
  /** Which panel the column is showing. */
  activeId: string | null;
  /** Fold the column to its strip — the page's toggle, pressed while its panel is showing. */
  close: () => void;
  /** Register the page's panel (its tab and strip icon). Returns the unregister. */
  registerPanel: (panel: DocumentAsidePanel) => () => void;
  /** Open the column to a panel (a bubble was clicked, the page opened its panel). */
  open: (panelId?: string) => void;
}

/**
 * The document call's panel id (SPEC §2.1, §2.3, §2.6): the start drawer, the
 * call settings and the call side panel take turns in this one slot.
 */
export const CALL_ASIDE_PANEL_ID = 'call';

export const DocumentAsideContext = createContext<DocumentAsideApi | null>(null);

/** Null outside the explorer — a bare page has no column to offer. */
export function useDocumentAsideOptional(): DocumentAsideApi | null {
  return useContext(DocumentAsideContext);
}
