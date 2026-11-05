// frontend/src/pages/SharedRecordingPage.tsx
//
// The page a share link opens.
//
// ## Why this exists
//
// platform-api has had the whole share feature since it was written:
// `POST /api/recordings/:id/share` mints a participant-gated token with a TTL
// and a view counter, and `GET /api/recordings/share/:token/playback` serves
// the media **without authentication** — deliberately, because the entire
// point is to reach someone who was not in the call and may not have an
// account. It had zero consumers. Worse, the `shareUrl` the mint endpoint
// hands back is `/recordings/share/<token>`, which the app's router matched
// against `/recordings/:recordingId`, redirected to
// `/social/recordings/share`, and answered with "That recording doesn't
// exist, or you weren't in that call." The API was handing out a URL its own
// app 404s.
//
// ## Why it is mounted above the auth gate
//
// `App` branches on `auth.status` before it renders `<Routes>` at all, so an
// unauthenticated visitor gets the login form no matter what URL they opened.
// For every other page that is right. For this one it defeats the feature: an
// unauthenticated playback endpoint reached only by people who are signed in
// is a private link with extra steps. So App checks for this path before the
// auth branch and renders this page directly.
//
// ## What it deliberately does not show
//
// The share response carries media only — `composeStatus`, `mediaState`,
// `composedUrl`, `playlistUrl`, `expiresAt`. No title, no participant list, no
// transcript. That is the correct shape for a link handed to someone outside
// the call, and this page does not go looking for the rest: everything else
// about a recording is behind the participant gate, and reaching around it
// here would turn a "watch this one video" link into a directory listing.

import { useEffect, useState } from 'react';
import { Banner, Button } from '@connorhoehn/ui-components/shared';
import { RecordingPlayer } from '@connorhoehn/ui-components/video';
import { RecordingMediaNotice } from '../components/recordings/RecordingMediaNotice';
import {
  MAX_PROCESSING_POLLS,
  PROCESSING_POLL_MS,
} from '../hooks/useComposedUrlRefresh';

const PLATFORM_API_URL =
  (import.meta.env as Record<string, string | undefined>).VITE_PLATFORM_API_URL ?? '/api';

/** The path a minted `shareUrl` points at. Kept next to the matcher below. */
export const SHARE_PATH_PREFIX = '/recordings/share/';

/**
 * The share token in `pathname`, or null when this is not a share URL.
 *
 * Exported because `App` has to make this decision before the router exists —
 * see the header. A trailing slash or an empty token is not a share link; it
 * falls through to the normal routes, which is where `/recordings` belongs.
 */
export function shareTokenFromPath(pathname: string): string | null {
  if (!pathname.startsWith(SHARE_PATH_PREFIX)) return null;
  const rest = pathname.slice(SHARE_PATH_PREFIX.length).split('/')[0];
  return rest ? decodeURIComponent(rest) : null;
}

interface SharePlayback {
  composeStatus?: string | null;
  mediaState?: string | null;
  composedUrl?: string | null;
  playlistUrl?: string | null;
  expiresAt?: string | null;
}

/** The URL that will actually play, or null when there isn't one yet. */
function mediaUrl(data: SharePlayback): string | null {
  return data.playlistUrl ?? data.composedUrl ?? null;
}

/**
 * Whether this response carries media worth handing to the player.
 *
 * Shared by the render and by the poll scheduler so the two cannot
 * disagree about what "ready" means — a poll that kept running against a
 * playing video, or a video hidden behind a panel that had stopped
 * polling, are both one edited predicate away.
 */
function isPlayable(data: SharePlayback): boolean {
  return Boolean(mediaUrl(data)) && data.mediaState !== 'processing';
}

type LoadState =
  | { phase: 'loading' }
  | { phase: 'gone' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; data: SharePlayback };

export function SharedRecordingPage({ shareToken }: { shareToken: string }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  // Bumped by "Try again". The fetch lives in an effect keyed on the token,
  // so a retry that only set `phase: 'loading'` re-rendered the spinner and
  // never re-ran the effect — the page sat on "Opening the recording…"
  // forever, and a reload was the only way out. The attempt counter is the
  // thing that actually changed, so it belongs in the dependency list.
  const [attempt, setAttempt] = useState(0);
  // Background re-checks while compose is still running. Separate from
  // `attempt` because the two want different treatment on screen: a manual
  // retry SHOULD blank the panel and show a spinner, and a poll that fires
  // every twenty seconds must not — otherwise the "still putting this
  // together" panel it is refreshing flickers away and back forever.
  const [poll, setPoll] = useState(0);
  // The player was handed a real URL and could not play it. Only the
  // `<video>` element knows this, so it has to travel back up from the
  // player's onError; without it a dead media URL renders as a black
  // rectangle with no words on it at all.
  const [playbackFailed, setPlaybackFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (poll === 0) setState({ phase: 'loading' });
    setPlaybackFailed(false);

    fetch(
      `${PLATFORM_API_URL}/api/recordings/share/${encodeURIComponent(shareToken)}/playback`,
    )
      .then(async (res) => {
        if (cancelled) return;
        // The server answers 404 for a token that never existed AND for one
        // that has expired, and does not say which. Rather than guess, the
        // copy below covers both — an invented "this expired" would be a
        // confident claim we cannot support.
        if (res.status === 404) { setState({ phase: 'gone' }); return; }
        if (!res.ok) {
          setState({ phase: 'error', message: `HTTP ${res.status}` });
          return;
        }
        setState({ phase: 'ready', data: (await res.json()) as SharePlayback });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          phase: 'error',
          message: err instanceof Error ? err.message : 'request failed',
        });
      });

    return () => { cancelled = true; };
  }, [shareToken, attempt, poll]);

  // A link minted the moment a call ends genuinely arrives before compose
  // finishes, and the recipient has no account, no recordings list, and no
  // other way back — so "check back in a minute" was asking them to
  // remember a URL and re-type it. Re-ask on the same bounded schedule the
  // signed-in page uses, then stop and say so rather than polling forever.
  const stillComposing =
    state.phase === 'ready' && !isPlayable(state.data) && !playbackFailed;
  const gaveUpWaiting = stillComposing && poll >= MAX_PROCESSING_POLLS;

  useEffect(() => {
    if (!stillComposing || gaveUpWaiting) return;
    const t = setTimeout(() => setPoll((n) => n + 1), PROCESSING_POLL_MS);
    return () => clearTimeout(t);
  }, [stillComposing, gaveUpWaiting, poll]);

  return (
    <div className="min-h-screen bg-[var(--color-surface-inset)] px-4 py-8">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold text-[var(--color-text-primary)]">
            Shared recording
          </h1>
          <p className="text-xs text-[var(--color-text-tertiary)]">
            Someone who was in this call shared it with you. You don&apos;t need
            an account to watch it.
          </p>
        </header>

        {state.phase === 'loading' && (
          <div
            className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-8 text-center text-sm text-[var(--color-text-secondary)]"
            data-testid="shared-recording-loading"
            aria-busy="true"
          >
            Opening the recording…
          </div>
        )}

        {state.phase === 'gone' && (
          <Banner variant="warning" title="This link doesn’t work" data-testid="shared-recording-gone">
            This link no longer works. Share links stop working when they
            expire, and whoever sent it can send a new one.
          </Banner>
        )}

        {state.phase === 'error' && (
          <Banner variant="error" title="Service unreachable" data-testid="shared-recording-error">
            Couldn&apos;t reach the recording service ({state.message}).{' '}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => { setPoll(0); setAttempt((n) => n + 1); }}
            >
              Try again
            </Button>
          </Banner>
        )}

        {state.phase === 'ready' && (
          <SharedPlayer
            data={state.data}
            playbackFailed={playbackFailed}
            onPlaybackError={() => setPlaybackFailed(true)}
            stillWaiting={stillComposing && !gaveUpWaiting}
            gaveUpWaiting={gaveUpWaiting}
            onRetry={() => { setPoll(0); setAttempt((n) => n + 1); }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The media half, once the token resolved.
 *
 * Split out so the "still composing" case can reuse `RecordingMediaNotice`
 * rather than growing a second vocabulary for the same states. A share link
 * minted moments after a call really can arrive before compose finishes, and
 * "Playback error" would be the wrong thing to say about it.
 */
function SharedPlayer({
  data,
  playbackFailed,
  onPlaybackError,
  stillWaiting,
  gaveUpWaiting,
  onRetry,
}: {
  data: SharePlayback;
  playbackFailed: boolean;
  onPlaybackError: () => void;
  stillWaiting: boolean;
  gaveUpWaiting: boolean;
  onRetry: () => void;
}) {
  const url = mediaUrl(data);
  // A file that parses and holds nothing.
  //
  // The share endpoint calls a 796-byte per-leg stub `playable` — compose
  // failed, and the fallback it reached for has a valid header and no
  // frames. The browser loads it without firing `error`, so `onError`
  // never runs and the recipient gets a player reading 0:00 / 0:00 over a
  // black rectangle: the exact "two words of blame for three situations"
  // problem RecordingMediaNotice was built to end, arriving as zero words
  // instead.
  //
  // Duration is the signal, and deliberately NOT the video dimensions.
  // Measured on the stub: `duration: Infinity`, `videoWidth/Height: 0` —
  // and 0×0 is exactly what a legitimate AUDIO-ONLY recording reports too.
  // Rooms here are routinely created `audioOnly: true`, so keying off
  // dimensions would declare every genuine audio recording empty. A real
  // recording of either kind has a finite, positive duration; this file
  // has neither, which is what makes it unplayable rather than merely
  // pictureless.
  const [emptyFile, setEmptyFile] = useState(false);
  useEffect(() => { setEmptyFile(false); }, [url]);

  return (
    <>
      {isPlayable(data) && !playbackFailed && !emptyFile ? (
        <RecordingPlayer
          playlistUrl={url as string}
          autoPlay
          onError={onPlaybackError}
          onLoadedMetadata={(durationSec) => {
            if (!Number.isFinite(durationSec) || durationSec <= 0) setEmptyFile(true);
          }}
        />
      ) : (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
          <RecordingMediaNotice
            // An empty file is a settled answer, not a pending one, so it
            // reports as `unavailable` and lets the notice pick the wording
            // from `composeStatus` — the same vocabulary the signed-in page
            // uses for the same file, rather than a second one invented here.
            mediaState={(emptyFile ? 'unavailable' : data.mediaState ?? 'processing') as never}
            composeStatus={(data.composeStatus ?? null) as never}
            playbackFailed={playbackFailed}
            accessDenied={false}
            requestError={null}
            onRetry={onRetry}
          />
        </div>
      )}
      {stillWaiting && (
        <p
          className="text-xs text-[var(--color-text-tertiary)]"
          data-testid="shared-recording-polling"
          aria-live="polite"
        >
          Checking again every {Math.round(PROCESSING_POLL_MS / 1000)} seconds —
          you can leave this page open.
        </p>
      )}
      {gaveUpWaiting && (
        <Banner
          variant="warning"
          title="Still not ready"
          data-testid="shared-recording-gave-up"
        >
          This recording has been assembling for a few minutes and still
          isn&apos;t ready, so we&apos;ve stopped checking.{' '}
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Check again
          </Button>
        </Banner>
      )}
      {data.expiresAt && (
        <p
          className="text-xs text-[var(--color-text-tertiary)]"
          data-testid="shared-recording-expiry"
        >
          This link works until {new Date(data.expiresAt).toLocaleString()}.
        </p>
      )}
    </>
  );
}

export default SharedRecordingPage;
