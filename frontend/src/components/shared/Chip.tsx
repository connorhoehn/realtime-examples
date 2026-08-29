import type { CSSProperties, ReactNode } from 'react';

export type ChipTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'caution' | 'purple';

const SOFT: Record<ChipTone, { background: string; color: string }> = {
  neutral: { background: 'var(--color-surface-hover, #f1f5f9)', color: 'var(--color-text-secondary, #475569)' },
  // bg and fg are tokenised as a PAIR on purpose. Tokenising only the ink
  // (which is how `danger` was left) inverts in dark mode: the text flips to a
  // light tint while the background stays frozen pale, which is the same
  // white-on-white class of bug the theming sweep exists to remove. Each
  // fallback is the literal it replaced, so light mode is byte-identical.
  success: { background: 'var(--color-success-bg, #f0fdf4)', color: 'var(--color-success-fg, #16a34a)' },
  warning: { background: 'var(--color-warning-bg, #fffbeb)', color: 'var(--color-warning-fg, #d97706)' },
  danger:  { background: 'var(--color-danger-bg, #fef2f2)',  color: 'var(--color-danger-fg, #dc2626)' },
  info:    { background: 'var(--color-info-bg, #eff6ff)',    color: 'var(--color-info-fg, #2563eb)' },
  caution: { background: 'var(--color-caution-bg, #fff7ed)', color: 'var(--color-caution-fg, #ea580c)' },
  // `purple` has NO token family in ui-components — deliberately left literal
  // rather than mapped onto a near-neighbour, which would silently change the
  // colour. If purple chips need to survive dark mode, add --color-purple-bg
  // /-fg to ui-components' styles.css first, then swap here.
  purple:  { background: '#faf5ff', color: '#9333ea' },
};

const SOLID: Record<ChipTone, { background: string; color: string }> = {
  neutral: { background: '#64748b', color: '#fff' },
  success: { background: '#16a34a', color: '#fff' },
  warning: { background: '#d97706', color: '#fff' },
  danger:  { background: '#dc2626', color: '#fff' },
  info:    { background: '#2563eb', color: '#fff' },
  caution: { background: '#ea580c', color: '#fff' },
  purple:  { background: '#9333ea', color: '#fff' },
};

const SIZE: Record<'sm' | 'xs', CSSProperties> = {
  sm: { padding: '2px 8px', fontSize: 11 },
  xs: { padding: '1px 6px', fontSize: 10 },
};

export interface ChipProps {
  tone?: ChipTone;
  size?: 'sm' | 'xs';
  /** Solid fill (dark bg + white text) instead of soft tint. */
  solid?: boolean;
  /** Monospace font — for count badges. */
  mono?: boolean;
  children: ReactNode;
  title?: string;
  style?: CSSProperties;
  'data-testid'?: string;
  'aria-label'?: string;
}

export default function Chip({
  tone = 'neutral',
  size = 'sm',
  solid = false,
  mono = false,
  children,
  title,
  style,
  'data-testid': testId,
  'aria-label': ariaLabel,
}: ChipProps) {
  const palette = solid ? SOLID[tone] : SOFT[tone];
  return (
    <span
      data-testid={testId}
      aria-label={ariaLabel}
      title={title}
      style={{
        display: 'inline-block',
        borderRadius: 4,
        fontWeight: 600,
        fontFamily: mono ? 'monospace' : 'inherit',
        lineHeight: 1.4,
        whiteSpace: 'nowrap',
        ...SIZE[size],
        ...palette,
        ...style,
      }}
    >
      {children}
    </span>
  );
}
