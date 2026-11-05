// frontend/src/components/call/CallPickerPopover.tsx
//
// "Who do you want to call?" — the surface behind the toolbar's single
// Call button.
//
// It is a POPOVER, not a dialog. The operator's constraint is explicit:
// never more than one modal stacked on the screen. InlinePopover portals to
// document.body at z-9500 (under modals at 10000), anchors to the trigger,
// and dismisses on outside-click / Esc, so the incoming-call toast and the
// hangout overlay can still open over it without a stack.
//
// Everything inside is library: <InviteCandidateList> renders the roster
// (search, Online/Offline grouping, presence dots, selection, confirm) and
// <SegmentedControl> carries the video-vs-audio choice that used to be two
// separate toolbar buttons.
//
// ── What the rows are allowed to claim ────────────────────────────────
// Presence in this app has NO activity signal. The heartbeat fires on a
// 30s timer whether or not the human is at the keyboard, and roster rows
// are governed by the gateway's `offline` frame rather than by heartbeat
// age (see hooks/usePresence.ts — TTL-filtering roster rows was measured
// to evict people who were demonstrably still connected). `idle`/`away` is
// never published by anything.
//
// So the only honest distinction available is CONNECTED vs NOT, and that
// is exactly what this picker draws:
//
//   • connected      → selectable, live presence dot
//   • not connected  → dimmed, non-selectable, labelled "Offline"
//
// which is also the useful rule: ringing someone with no live socket
// reaches nobody. What this picker deliberately does NOT do is dim someone
// for being "idle" — there is no signal for it, and a made-up one would
// hide people who are actually there.
//
// "Already on a call" reuses the busy model shipped 2026-08-25 —
// HangoutDomainProvider's inCallUserCalls map, fed by `user-status` frames.
// It is an annotation, NOT a block: those rows stay selectable, because
// callUser() already routes a click at a busy person into the knock /
// join-in-progress path (private dm: lobbies ask; open lobbies walk in).

import { useMemo, useState, type RefObject } from 'react';
import { InlinePopover, SegmentedControl, Button } from '@connorhoehn/ui-components/shared';
import { InviteCandidateList, type InviteCandidate } from '@connorhoehn/ui-components/shared';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';

export type CallMode = 'video' | 'audio';

export interface CallPickerPopoverProps {
  open: boolean;
  onClose: () => void;
  /** Anchor element — the Call button's wrapper. */
  trigger: RefObject<HTMLElement | null>;
  /** Who is on a call right now, and which one. */
  inCallUserCalls: Map<string, { lobbyName: string; callId: string }>;
  /** Ring one person (handles knock / join-in-progress). */
  onCallUser: (userId: string, displayName: string, audioOnly: boolean) => void;
  /** Ring several people into one group lobby. */
  onCallUsers: (
    targets: Array<{ userId: string; displayName: string }>,
    audioOnly: boolean,
  ) => void;
  /** Open the shared, walk-in-able lobby (the old ambient Hangout button). */
  onOpenHangout: (audioOnly: boolean) => void;
}

const MODE_OPTIONS = [
  { value: 'video', label: 'Video' },
  { value: 'audio', label: 'Audio' },
];

export function CallPickerPopover({
  open,
  onClose,
  trigger,
  inCallUserCalls,
  onCallUser,
  onCallUsers,
  onOpenHangout,
}: CallPickerPopoverProps) {
  const people = usePeopleDirectory();
  const [mode, setMode] = useState<CallMode>('video');
  const audioOnly = mode === 'audio';

  const candidates = useMemo<InviteCandidate[]>(
    () =>
      people.map((p) => ({
        userId: p.userId,
        name: p.displayName,
        avatarUrl: p.avatarUrl,
        color: p.color,
        online: p.online,
        // Offline is the ONLY thing we disable on. See the header comment.
        disabled: !p.online,
        statusLabel: !p.online
          ? 'Offline'
          : inCallUserCalls.has(p.userId)
            ? 'On a call'
            : undefined,
      })),
    [people, inCallUserCalls],
  );

  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of people) m.set(p.userId, p.displayName);
    return m;
  }, [people]);

  const handleCall = (userIds: string[]) => {
    if (userIds.length === 0) return;
    onClose();
    if (userIds.length === 1) {
      const id = userIds[0];
      onCallUser(id, nameById.get(id) ?? id, audioOnly);
      return;
    }
    onCallUsers(
      userIds.map((id) => ({ userId: id, displayName: nameById.get(id) ?? id })),
      audioOnly,
    );
  };

  return (
    <InlinePopover
      trigger={trigger}
      open={open}
      onClose={onClose}
      placement="bottom-end"
      aria-label="Start a call"
      data-testid="call-picker"
      // `bg-surface` is belt-and-braces. InlinePopover painted a literal
      // `bg-white` until ui-components 2.113.0, which under [data-theme=dark]
      // left near-white text on a white card. The library is fixed now and
      // twMerge means this line is a no-op either way (the token IS #ffffff
      // in light mode) — it just keeps the panel readable if the pin ever
      // rolls back.
      className="w-[300px] bg-surface p-3"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
            Start a call
          </span>
          <SegmentedControl
            options={MODE_OPTIONS}
            value={mode}
            onChange={(v) => setMode(v as CallMode)}
            size="sm"
          />
        </div>

        <InviteCandidateList
          candidates={candidates}
          onInvite={handleCall}
          confirmLabel="Call"
          confirmLoadingLabel="Calling…"
          searchable
          grouped
          resetKey={open}
          data-testid="call-picker-people"
        />

        <div className="flex flex-col gap-1 border-t border-border pt-2">
          <Button
            variant="ghost"
            size="sm"
            fullWidth
            onClick={() => {
              onClose();
              onOpenHangout(audioOnly);
            }}
            data-testid="call-picker-open-hangout"
          >
            Open the shared hangout instead
          </Button>
          <span className="text-[11px] text-text-tertiary">
            Anyone can walk into the shared hangout. Offline people can’t be rung.
          </span>
        </div>
      </div>
    </InlinePopover>
  );
}

export default CallPickerPopover;
