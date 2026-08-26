// frontend/src/constants/styles.ts
//
// Shared inline-style constants for the app (per PIPELINES_PLAN.md §19.5).
//
// STYLE CONVENTIONS — reach for these tokens before writing inline literals:
//
//   tableCellStyle   — pipeline table <td> base (pad + 12px font + secondary text)
//   pageContainerStyle — page root wrapper (24px pad, flex col, gap 12)
//   topBarStyle      — header/toolbar bar (40–56px height, flex row, 24px gutter)
//   chipStyle(v)     — status/category chip (11px, 600 weight, pill shape)
//   fieldStyle       — text input (border, pad, inherit font)
//   saveBtnStyle(d)  — primary confirm button (primary bg, 600 weight)
//   cancelBtnStyle   — neutral cancel button (text-only, #64748b)
//   menuBtn          — dropdown item (full-width, 8/14px pad)
//
// When you need a variant, spread the token and override only what differs:
//   style={{ ...tableCellStyle, fontFamily: 'monospace', fontSize: 11 }}
//
// New tokens for recurring triples belong here — not inline in the component.

import type { CSSProperties } from 'react';

// ---------------------------------------------------------------------------
// Color palette (per §18.17)
// ---------------------------------------------------------------------------

// Every entry resolves a ui-components design token, with the previous
// literal kept as the var() fallback.
//
// These names always MIRRORED the token names but froze light values, so
// the ~500 call sites across this app painted a permanently-light UI. Once
// ui-components shipped a real `[data-theme="dark"]` palette the app's
// theme toggle went live and every one of those surfaces became a white
// slab inside a dark shell. Resolving the tokens here themes them all at
// the source — no call site changes.
//
// Safe because these strings only ever reach CSS: verified zero canvas
// consumers (fillStyle/strokeStyle/shadowColor cannot resolve var()), no
// string math on the values, and no <input type="color"> reads them. Keep
// it that way — a var() string is not a color you can compute with.
export const colors = {
  // Brand
  primary:        'var(--color-primary, #646cff)',
  primaryHover:   'var(--color-primary-hover, #4f55ff)',

  // Text
  textPrimary:    'var(--color-text-primary, #0f172a)',
  textSecondary:  'var(--color-text-secondary, #475569)',
  textTertiary:   'var(--color-text-tertiary, #94a3b8)',
  /** WCAG AA–compliant alternative to textTertiary for vision UI help text.
   *  No dedicated token exists, so it resolves the secondary ink — which is
   *  the stronger of the two in both themes, preserving the intent. */
  textTertiaryStrong: 'var(--color-text-secondary, #6b7280)',
  textDisabled:   'var(--color-text-disabled, #cbd5e1)',

  // Surfaces
  surface:        'var(--color-surface, #ffffff)',
  surfaceInset:   'var(--color-surface-inset, #fafbfc)',
  surfacePanel:   'var(--color-surface-panel, #f8fafc)',
  surfaceHover:   'var(--color-surface-hover, #f1f5f9)',

  // Borders
  border:         'var(--color-border, #e2e8f0)',
  borderEmphasis: 'var(--color-border-emphasis, #cbd5e1)',
  borderField:    'var(--color-border-field, #d1d5db)',

  // Pipeline / state colors
  state: {
    idle:      'var(--color-state-idle, #d1d5db)',
    pending:   'var(--color-state-pending, #93c5fd)',
    running:   'var(--color-state-running, #2563eb)',
    awaiting:  'var(--color-state-awaiting, #f59e0b)',
    completed: 'var(--color-state-completed, #16a34a)',
    failed:    'var(--color-state-failed, #dc2626)',
    skipped:   'var(--color-state-skipped, #d1d5db)',
  },
} as const;

// ---------------------------------------------------------------------------
// Form field — canonical text input style
// Source: AttachmentsPanel.tsx
// ---------------------------------------------------------------------------

// The literals below were frozen LIGHT values, which is the same defect the
// `colors` map above already fixed: the input painted a #f9fafb slab with
// near-black ink inside a dark shell. Every value resolves a token with the
// old literal as the var() fallback, so light mode is byte-identical.
export const fieldStyle: CSSProperties = {
  flex: 1, minWidth: 120,
  border: `1px solid ${colors.borderField}`, borderRadius: 6, padding: '6px 10px',
  fontSize: 13, fontFamily: 'inherit',
  background: 'var(--color-surface-inset, #f9fafb)',
  color: colors.textPrimary,
  outline: 'none',
};

// ---------------------------------------------------------------------------
// Primary (save / confirm) button
// Source: AttachmentsPanel.tsx
// ---------------------------------------------------------------------------

// NOTE the deliberate literal: `--color-primary` LIGHTENS in dark mode
// (#646cff → #8b91ff) because it normally sits on a light page. White text
// on #8b91ff is 2.77:1 — under the 3:1 WCAG 1.4.11 floor — so resolving the
// token here would BREAK this button rather than fix it. #646cff carries
// white at 4.6:1 and is correct in both themes. Same reasoning as
// --color-call-chrome-accent in ui-components/src/styles.css.
export const saveBtnStyle = (disabled: boolean): CSSProperties => ({
  padding: '6px 14px', fontSize: 13, fontWeight: 600,
  background: '#646cff', color: '#fff', border: 'none',
  borderRadius: 6, cursor: disabled ? 'not-allowed' : 'pointer',
  fontFamily: 'inherit', opacity: disabled ? 0.5 : 1, flexShrink: 0,
});

// ---------------------------------------------------------------------------
// Neutral cancel / close button (text-only, no background)
// Source: AttachmentsPanel.tsx
// ---------------------------------------------------------------------------

export const cancelBtnStyle: CSSProperties = {
  padding: '6px 12px', fontSize: 13,
  // #64748b on the dark surface (#1e293b) is 2.5:1. Token flips to #cbd5e1.
  background: 'none', border: 'none', color: colors.textSecondary,
  cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
};

// ---------------------------------------------------------------------------
// Menu / dropdown item
// Source: DocumentTypesPage.tsx
// ---------------------------------------------------------------------------

export const menuBtn: CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left',
  padding: '8px 14px', fontSize: 13, border: 'none',
  background: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
};

// ---------------------------------------------------------------------------
// Status chip — NEW shared component-style for small status indicators
// 11px font, 600 weight, 2px 8px padding, 4px border-radius.
// ---------------------------------------------------------------------------

export type ChipVariant = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

// Each literal below was EXACTLY the light value of the matching ui-components
// tone token, so resolving the tokens is pixel-identical in light mode and
// flips the whole chip pair (soft tint + saturated ink → dark tint + light
// ink) in dark, instead of leaving pastel slabs floating on a dark page.
const CHIP_PALETTE: Record<ChipVariant, { background: string; color: string }> = {
  neutral: { background: 'var(--color-neutral-bg, #f1f5f9)', color: 'var(--color-neutral-fg, #475569)' },
  success: { background: 'var(--color-success-bg, #f0fdf4)', color: 'var(--color-success-fg, #16a34a)' },
  warning: { background: 'var(--color-warning-bg, #fffbeb)', color: 'var(--color-warning-fg, #d97706)' },
  danger:  { background: 'var(--color-danger-bg, #fef2f2)',  color: 'var(--color-danger-fg, #dc2626)' },
  info:    { background: 'var(--color-info-bg, #eff6ff)',    color: 'var(--color-info-fg, #2563eb)' },
};

// ---------------------------------------------------------------------------
// Table cell — pipeline run/pipeline list rows
// Padding + 12px font + secondary text; spread and override as needed.
// ---------------------------------------------------------------------------

export const tableCellStyle: CSSProperties = {
  padding: '10px 12px',
  fontSize: 12,
  color: colors.textSecondary,
};

// ---------------------------------------------------------------------------
// Page container — outermost wrapper for full-page pipeline views
// ---------------------------------------------------------------------------

export const pageContainerStyle: CSSProperties = {
  padding: 24,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

// ---------------------------------------------------------------------------
// Top bar — sticky header / toolbar strip shared across pipeline pages
// ---------------------------------------------------------------------------

export const topBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '0 24px',
  height: 48,
  borderBottom: `1px solid ${colors.border}`,
  background: colors.surface,
  flexShrink: 0,
};

export const chipStyle = (variant: ChipVariant): CSSProperties => {
  const { background, color } = CHIP_PALETTE[variant];
  return {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 600,
    background,
    color,
    fontFamily: 'inherit',
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
  };
};
