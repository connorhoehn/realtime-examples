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
import { Banner, Button } from '@connorhoehn/ui-components';
import { RecordingPlayer } from '@connorhoehn/ui-components/video';
import { RecordingMediaNotice } from '../components/recordings/RecordingMediaNotice';

const PLATFORM_API_URL =
  (import.meta as any).env?.VITE_PLATFORM_API_URL ?? '/api';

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

type LoadState =
  | { phase: 'loading' }
  | { phase: 'gone' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; data: SharePlayback };

export function SharedRecordingPage({ shareToken }: { shareToken: string }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'loading' });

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
  }, [shareToken]);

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
              onClick={() => setState({ phase: 'loading' })}
            >
              Try again
            </Button>
          </Banner>
        )}

        {state.phase === 'ready' && <SharedPlayer data={state.data} />}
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
function SharedPlayer({ data }: { data: SharePlayback }) {
  const url = data.playlistUrl ?? data.composedUrl ?? null;
  const playable = Boolean(url) && data.mediaState !== 'processing';

  return (
    <>
      {playable ? (
        <RecordingPlayer playlistUrl={url as string} autoPlay />
      ) : (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
          <RecordingMediaNotice
            mediaState={(data.mediaState ?? 'processing') as never}
            composeStatus={(data.composeStatus ?? null) as never}
            playbackFailed={false}
            accessDenied={false}
            requestError={null}
          />
        </div>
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
