// frontend/src/components/ReactionButtons.tsx
//
// Grid of 12 emoji reaction buttons. Clicking a button calls onReact(emoji).
// Buttons are disabled (with reduced opacity) when the disabled prop is true.
//
// Migrated to `Inline` (wrapping flex row) + `IconButton` (per-emoji button,
// which already handles the disabled/opacity state) from ui-components,
// per the repo CLAUDE.md frontend rule — no inline style={{...}} literals.

import { IconButton, Inline } from '@connorhoehn/ui-components/shared';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  onReact: (emoji: string) => void;
  disabled?: boolean;  // true when connectionState !== 'connected'
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const EMOJIS = ['❤️', '😂', '👍', '👎', '😮', '😢', '😡', '🎉', '🔥', '⚡', '💯', '🚀'] as const;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ReactionButtons({ onReact, disabled = false }: Props) {
  return (
    <Inline gap="xs" wrap>
      {EMOJIS.map((emoji) => (
        <IconButton
          key={emoji}
          onClick={() => onReact(emoji)}
          disabled={disabled}
          variant="ghost"
          size="sm"
          aria-label={emoji}
          title={emoji}
          className="border border-border text-[1.125rem] leading-none"
        >
          {emoji}
        </IconButton>
      ))}
    </Inline>
  );
}
