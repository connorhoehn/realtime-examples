// frontend/src/components/CollapsedIconStrip.tsx
//
// Narrow icon-only sidebar shown when the main CollapsibleSidebar is
// collapsed. Replaces the previous "fully hidden + overlay hamburger"
// pattern with a persistent full-height column that surfaces:
//   - Expand button (a menu glyph) at the top
//   - Connection status dot
//   - Section icons (documents, pipelines) — clickable to
//     navigate, with the assumption that landing on the section will give
//     the user the full UI without needing the sidebar expanded
//
// Width is 56px to match SIDEBAR_COLLAPSED_WIDTH in AppLayout.

import type { ReactNode } from 'react';
import { BranchIcon, DocumentIcon, MenuIcon } from '@connorhoehn/ui-components/shared';

type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface CollapsedIconStripProps {
  connectionState: ConnectionState;
  onExpand: () => void;
  onDocuments: () => void;
  onPipelines: () => void;
}

// The strip's only colour is the button's own `text-text-secondary`, which is
// what the glyphs inherit through currentColor — so they flip with the theme
// rather than staying dark on dark chrome, which is what the emoji they
// replaced did.
const BUTTON_CLASS =
  'flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg ' +
  'border-none bg-transparent p-0 font-[inherit] text-text-secondary ' +
  'transition-colors duration-150 ease-in-out hover:bg-surface-hover';

function dotClass(state: ConnectionState): string {
  const tone =
    state === 'connected' ? 'bg-success'
    : state === 'connecting' || state === 'reconnecting' ? 'bg-warning'
    : 'bg-danger';
  return `mx-auto my-1.5 h-2 w-2 rounded-full ${tone}`;
}

function IconButton({
  icon,
  title,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={BUTTON_CLASS}
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}

export function CollapsedIconStrip({
  connectionState,
  onExpand,
  onDocuments,
  onPipelines,
}: CollapsedIconStripProps) {
  return (
    <div
      data-testid="collapsed-icon-strip"
      className="flex h-full flex-col items-center gap-1"
    >
      <IconButton icon={<MenuIcon size={18} />} title="Expand sidebar" onClick={onExpand} />
      <div
        className={dotClass(connectionState)}
        title={`Connection: ${connectionState}`}
        aria-label={`Connection: ${connectionState}`}
      />
      <div className="h-2" />
      <IconButton icon={<DocumentIcon size={18} />} title="Documents" onClick={onDocuments} />
      <IconButton icon={<BranchIcon size={18} />} title="Pipelines" onClick={onPipelines} />
    </div>
  );
}

export default CollapsedIconStrip;
