// GoLiveHeaderControl — "Go live" as one action among the header's, not a
// banner above the conversation.
//
// The library's GoLiveButton is a full-width pill with a hint line under it,
// built for a surface that has room to explain itself. Above a conversation
// header it read as a second header: a red bar, a grey sentence, and only
// then the room's name. This is the same contract — the same three states,
// the same claims, the same props — at header density: a secondary button
// with a red dot while idle, a danger chip while on air, the explanatory
// sentence on the tooltip, and the END control beside the chip because the
// broadcaster stops where they started.
//
// What it must not do is lie differently from the pill. `live` is ON AIR, not
// "a session exists"; `streamReady === false` and a cut connection are both
// shown as a warning chip, never as "Live"; a measured 0 is shown and an
// unmeasured audience is not. See GoLiveButton in ui-components for why each
// of those distinctions exists — this file only changes where they are drawn.
//
// Composed from ui-components primitives (Button, Chip). A `compact` mode on
// GoLiveButton itself is the durable home for this chrome; this control is
// what the page can render against the pinned release today.

import { Button, Chip } from '@connorhoehn/ui-components/shared';

export interface GoLiveHeaderControlProps {
  /** Actually broadcasting — media flowing, not merely a session object. */
  live?: boolean;
  /** Between the press and the broadcast being up. */
  starting?: boolean;
  /** Start the broadcast AND announce it to the channel. */
  onGoLive?: () => void;
  /** Ends it. Omit to render no End control; `endHint` then rides the chip's tooltip. */
  onEndBroadcast?: () => void;
  /** `null`/omitted is "nobody measured"; a numeric 0 is a measured empty house. */
  viewerCount?: number | null;
  /** `undefined` nobody checked; `false` the call is up and NOTHING is being broadcast. */
  streamReady?: boolean;
  /** The broadcaster's own transport, while live. */
  connection?: 'online' | 'unstable' | 'offline';
  /** Who gets told, named — e.g. `#design`. */
  channelName?: string;
  /** Why the last attempt did not work. */
  error?: string | null;
  /** Where the stop control is, or what pressing End does. */
  endHint?: string;
  /** Replaces the resting wording, e.g. "Go live (audio only)". */
  label?: string;
  disabled?: boolean;
  className?: string;
  'data-testid'?: string;
}

/** The sentence the pill used to print under itself; here it is the tooltip. */
function goLiveTooltip(channelName?: string): string {
  return `Starts a broadcast in ${channelName ?? 'this channel'} and tells everyone there.`;
}

export function GoLiveHeaderControl({
  live = false,
  starting = false,
  onGoLive,
  onEndBroadcast,
  viewerCount,
  streamReady,
  connection = 'online',
  channelName,
  error,
  endHint,
  label,
  disabled,
  className,
  'data-testid': testId = 'go-live',
}: GoLiveHeaderControlProps) {
  if (live) {
    // Two ways of not really being live, and the connection one wins: a
    // broadcaster whose transport is down has a more urgent problem than one
    // whose stream never published, and saying both at once says neither.
    const cut = connection !== 'online';
    const dark = cut || streamReady === false;
    const measured =
      typeof viewerCount === 'number' && Number.isFinite(viewerCount) && viewerCount >= 0;
    const status = cut
      ? connection === 'offline'
        ? 'Offline — nobody is receiving this'
        : 'Reconnecting — your audience may not be receiving this'
      : dark
        ? 'On the call — no stream yet'
        : measured
          ? `Live · ${viewerCount} watching`
          : 'Live';
    const statusHint = cut
      ? connection === 'offline'
        ? 'Your connection dropped. The broadcast resumes if it comes back.'
        : 'Your connection is unstable. What you see locally is not what they see.'
      : dark
        ? 'Nobody can watch yet — the stream has not started.'
        : onEndBroadcast
          ? 'You are broadcasting this room.'
          : endHint;

    return (
      <span
        data-testid={testId}
        data-live="true"
        data-stream={streamReady === undefined ? 'unknown' : streamReady ? 'ready' : 'pending'}
        data-connection={connection}
        className={['inline-flex items-center gap-1.5', className].filter(Boolean).join(' ')}
      >
        {/* Pressing "Go live" REPLACES the button with this chip, so a
            screen-reader user loses the element they were on; the live region
            reads the new state out. */}
        <span role="status" className="inline-flex">
          <Chip
            tone={dark ? 'warning' : 'danger'}
            size="xs"
            dot={dark ? 'static' : 'pulse'}
            title={statusHint}
            data-testid={`${testId}-status`}
          >
            {status}
          </Chip>
        </span>
        {onEndBroadcast && (
          <Button
            variant="ghost"
            size="sm"
            data-testid={`${testId}-end`}
            onClick={onEndBroadcast}
            title={endHint ?? 'End the broadcast for everyone watching'}
            aria-label="End the broadcast"
            className="h-8"
          >
            End
          </Button>
        )}
      </span>
    );
  }

  const tooltip = goLiveTooltip(channelName);
  return (
    <span className={['inline-flex items-center gap-2', className].filter(Boolean).join(' ')}>
      <Button
        variant="secondary"
        size="sm"
        data-testid={testId}
        data-live="false"
        disabled={disabled || starting}
        onClick={onGoLive}
        // In the accessible name as well as the tooltip: a `title` is not
        // announced by every screen reader and a touch user never sees one.
        title={starting ? 'Connecting — this takes a few seconds.' : tooltip}
        aria-label={starting ? 'Going live…' : `${label ?? 'Go live'} — ${tooltip}`}
        className="inline-flex h-8 items-center gap-1.5"
      >
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-danger" />
        <span>{starting ? 'Going live…' : (label ?? 'Go live')}</span>
      </Button>
      {/* A failure that only reverts the button reads as "the click did
          nothing", which is the one thing it definitely did not do. */}
      {error && (
        <span
          data-testid={`${testId}-error`}
          role="alert"
          title={error}
          className="max-w-[16rem] truncate text-xs text-danger-fg"
        >
          {error}
        </span>
      )}
    </span>
  );
}

export default GoLiveHeaderControl;
