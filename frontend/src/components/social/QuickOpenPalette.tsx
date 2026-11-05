// frontend/src/components/social/QuickOpenPalette.tsx
//
// ⌘K, wired to the things this page can actually open.
//
// The composer's hint row offers "⌘K to quickly open" and the hint is a button
// only when a host gives it somewhere to go — so the row would be a lie
// without this. The commands are the page's OWN data: the conversations on the
// rail and the documents the domain has, each running the same handler the
// rail row and the document chip already run. Nothing new is reachable from
// here; it is a faster way to the same doors.
//
// The provider owns cmd/ctrl+K globally, so the shortcut works from anywhere
// on the page and not only from inside the composer.
//
// `onReady` rather than a ref: `useCommandPalette` only exists BELOW the
// provider, and the composer that needs `open` is a sibling of it. Handing the
// function up once on mount keeps the provider where it belongs — around the
// page — without the caller reaching into it.

import { useEffect } from 'react';
import {
  CommandPalette,
  CommandPaletteProvider,
  useCommandPalette,
  type Command,
} from '@connorhoehn/ui-components/shared';

export type { Command as QuickOpenCommand };

function Ready({ onReady }: { onReady: (open: () => void) => void }) {
  const { open } = useCommandPalette();
  useEffect(() => { onReady(open); }, [open, onReady]);
  return <CommandPalette placeholder="Jump to a conversation or a document…" />;
}

export interface QuickOpenPaletteProps {
  commands: Command[];
  /** Called once with the palette's own `open`, for the composer's ⌘K hint. */
  onReady: (open: () => void) => void;
}

export function QuickOpenPalette({ commands, onReady }: QuickOpenPaletteProps) {
  return (
    <CommandPaletteProvider commands={commands} recentsKey="gateway:quick-open:recents">
      <Ready onReady={onReady} />
    </CommandPaletteProvider>
  );
}

export default QuickOpenPalette;
