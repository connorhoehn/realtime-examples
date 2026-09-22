// frontend/src/components/ReactionsOverlay.tsx
//
// Fixed overlay rendering ephemeral emoji reactions with per-emoji distinct animations.
// Each reaction appears at a random position and fades out after its animation completes.
// pointer-events: none ensures the overlay never blocks UI interaction.
//
// No ui-components primitive fits this (ui-components' `RisingParticles` is
// a decorative ambient background field, not a per-click emoji burst; there
// is no `ReactionBurst` composite). Migrated per the repo CLAUDE.md frontend
// rule anyway: the @keyframes + the static overlay/emoji classes now live in
// index.css (`.reactions-overlay`, `.reaction-emoji`, `.reaction-anim-*`)
// instead of a JSX <style> tag and style={{}} literals. The one remaining
// dynamic value — each reaction's spawn point — flows through the
// --reaction-x/--reaction-y custom properties consumed there, the same
// pattern used for CanvasCursorBoard/CursorCanvas/TextCursorOverlay.

import type { EphemeralReaction } from '../hooks/useReactions';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  reactions: EphemeralReaction[];
}

// ---------------------------------------------------------------------------
// Animation class map — one entry per emoji type. A lookup into a fixed,
// finite set of static classes, not a dynamic style — see index.css for the
// actual @keyframes and .reaction-anim-* rules.
// ---------------------------------------------------------------------------

const EMOJI_ANIMATION_CLASS: Record<string, string> = {
  '❤️':  'reaction-anim-heart',
  '😂':  'reaction-anim-laugh',
  '👍':  'reaction-anim-thumbsup',
  '👎':  'reaction-anim-thumbsdown',
  '😮':  'reaction-anim-wow',
  '😢':  'reaction-anim-cry',
  '😡':  'reaction-anim-angry',
  '🎉':  'reaction-anim-party',
  '🔥':  'reaction-anim-fire',
  '⚡':  'reaction-anim-lightning',
  '💯':  'reaction-anim-hundred',
  '🚀':  'reaction-anim-rocket',
};

const DEFAULT_ANIMATION_CLASS = 'reaction-anim-fade-up';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ReactionsOverlay({ reactions }: Props) {
  return (
    <div className="reactions-overlay">
      {reactions.map((reaction) => (
        <span
          key={reaction.id}
          className={`reaction-emoji ${EMOJI_ANIMATION_CLASS[reaction.emoji] ?? DEFAULT_ANIMATION_CLASS}`}
          style={{ '--reaction-x': `${reaction.x}%`, '--reaction-y': `${reaction.y}%` } as React.CSSProperties}
        >
          {reaction.emoji}
        </span>
      ))}
    </div>
  );
}
