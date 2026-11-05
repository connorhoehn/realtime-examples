// frontend/src/components/hangout/CallEndedNotice.tsx
//
// The explicit terminal state a call was missing (UX audit 2026-08-25).
//
// Before: when the other party hung up, refreshed or closed their tab,
// the survivor's widget simply stopped existing — "the page just returns
// to normal", with no "Carol left" and no "Call ended". A conversation
// ending is an event; it deserves a visible receipt.
//
// Deliberately a sibling of the overlay rather than part of it: by the
// time this renders the overlay has already unmounted (the call IS
// over), so it has to outlive it. Same fixed top-right slot as the
// incoming-call toast — they are mutually exclusive in practice — and
// styled only with utility classes that are present in the shipped
// ui-components.css (this app has no Tailwind build of its own).

import { useEffect } from 'react';
import { IconButton } from '@connorhoehn/ui-components/shared';

export interface CallEndedNoticeInfo {
  /** Display name of whoever left, when we know it. */
  name: string;
  /** 'hung-up' | 'peer-disconnected' | 'rejoin-grace-expired' | 'ended' */
  reason: string;
  /** Bump to re-show the notice for a subsequent call. */
  key: number;
}

export interface CallEndedNoticeProps {
  notice: CallEndedNoticeInfo | null;
  onDismiss: () => void;
  /** Auto-dismiss delay. Long enough to read, short enough not to nag. */
  autoDismissMs?: number;
}

function describe(notice: CallEndedNoticeInfo): string {
  const who = notice.name || 'The other person';
  switch (notice.reason) {
    case 'hung-up':
      return `${who} left the call.`;
    case 'rejoin-grace-expired':
      return `${who} disconnected and didn't come back.`;
    case 'peer-disconnected':
    case 'unload':
      return `${who} disconnected.`;
    case 'connection-lost':
      return 'The connection to the call was lost.';
    default:
      return notice.name ? `${who} left the call.` : 'Everyone else has left.';
  }
}

export function CallEndedNotice({
  notice,
  onDismiss,
  autoDismissMs = 8000,
}: CallEndedNoticeProps) {
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(onDismiss, autoDismissMs);
    return () => clearTimeout(t);
  }, [notice, onDismiss, autoDismissMs]);

  if (!notice) return null;

  return (
    <div
      data-testid="call-ended-notice"
      data-reason={notice.reason}
      role="status"
      className="fixed right-4 top-4 z-[10000] max-w-[360px]"
    >
      <div className="bg-white border border-border border-l-[3px] border-l-info rounded-lg px-4 py-3 shadow-md min-w-[260px] flex items-center justify-between gap-3">
        <span className="text-sm text-text-primary flex-1 leading-[1.35]">
          <strong className="font-semibold">Call ended.</strong>{' '}
          {describe(notice)}
        </span>
        <IconButton
          data-testid="call-ended-notice-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss call ended notice"
          variant="ghost"
          size="sm"
          className="shrink-0"
          icon={<span aria-hidden className="text-base leading-none">×</span>}
        />
      </div>
    </div>
  );
}
