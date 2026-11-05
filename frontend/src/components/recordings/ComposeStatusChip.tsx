// frontend/src/components/recordings/ComposeStatusChip.tsx
//
// The recording's compose state, on the metadata card, in one chip.
//
// The card used to carry a single green "Composed" chip that appeared when
// `composedUrl` was set — and `composedUrl` off the LVS webhook is always
// undefined, so the chip was permanently absent and its absence meant
// nothing. Worse, "Composed / not composed" is a boolean where the truth
// has six values, four of which are the difference between "wait" and
// "never".
//
// So: name the state. The words are LVS's own (`composeStatus`), not a
// translation, because the person reading this chip and the person reading
// the LVS logs need to be talking about the same thing.

import { Chip } from '@connorhoehn/ui-components/shared';
import type { ComposeStatus } from './RecordingMediaNotice';

/**
 * Tone and plain-English gloss per state. Tones come from the library's
 * semantic scale, which resolves through design tokens — so these stay
 * legible in dark mode without this file knowing anything about colour.
 */
const PRESENTATION: Record<
  ComposeStatus,
  { tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info'; label: string; title: string }
> = {
  ok: {
    tone: 'success',
    label: 'Composed',
    title: "Everyone's video was combined into one file.",
  },
  // NOT a warning. The grade came from comparing the output's length to
  // wall-clock while the windowed pipeline deliberately drops dead air, so
  // any call where somebody left early got marked down. The file exists and
  // plays. Legacy rows keep the label, so it will be on screen for a while —
  // it just shouldn't look like something went wrong.
  degraded: {
    tone: 'success',
    label: 'Composed',
    title:
      'Combined and playable. The "degraded" grade on older recordings came '
      + 'from measuring output length against wall-clock time, which counted '
      + 'trimmed silence as missing video.',
  },
  running: {
    tone: 'info',
    label: 'Composing',
    title: 'The combine step is running now.',
  },
  queued: {
    tone: 'info',
    label: 'Composing',
    title: 'Queued behind the combine step. This is where a recording waits.',
  },
  failed: {
    tone: 'danger',
    label: 'Compose failed',
    title: "The combine step ran and couldn't produce a usable file.",
  },
  skipped: {
    tone: 'neutral',
    label: 'Not composed',
    title:
      'There was nothing to combine — a solo call has one video leg, and one '
      + 'leg is already the whole recording.',
  },
};

export function ComposeStatusChip({ status }: { status?: ComposeStatus }) {
  if (!status) return null;
  const p = PRESENTATION[status];
  if (!p) return null;
  return (
    <Chip tone={p.tone} size="sm" title={p.title} data-testid="recording-compose-status">
      {p.label}
    </Chip>
  );
}

export default ComposeStatusChip;
