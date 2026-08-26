// frontend/src/pages/RecordingsPage.tsx
//
// "Past Calls" surface. Lists the authed user's recent recordings on
// the left, plays back the selected one on the right. URL-driven so
// deep links (/recordings/:recordingId) work out of the box.
//
// All chrome is from @connorhoehn/ui-components — no inline styles.

import { useEffect, useMemo, useState, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router';
import {
  RecordingList,
  RecordingPlayer,
  SummaryPanel,
  TranscriptPanel,
  PlaybackReactionsLayer,
  type RecordingListItem,
} from '@connorhoehn/ui-components/video';
import { Chip, PageHeader, PresenceAvatars } from '@connorhoehn/ui-components';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useTranscript } from '../hooks/useTranscript';
import { useComposedUrlRefresh } from '../hooks/useComposedUrlRefresh';
import { usePlaybackReactions } from '../hooks/usePlaybackReactions';

interface RecordingSummary {
  callId: string;
  recordingId: string;
  startedAt: string;
  endedAt: string;
  /** Length of the recorded MEDIA — the number the player's own timeline
   *  shows. Used to be the SFU channel-session lifetime, which overstated
   *  every recording (median +10.2s) and contradicted the player sitting
   *  directly above it. */
  durationMs: number;
  channelArn: string;
  lobbyName: string;
  thumbnailUrl?: string;
  /** R2 — composed playback URL (ffmpeg xstack grid of all per-peer tracks).
   *  When present, the FE uses this as the primary "playback" target —
   *  one video showing all participants tiled. Null for single-producer
   *  recordings (FE falls back to the LVS playback-token playlist). */
  composedUrl?: string;
  /** R2 — denormalized from the fan-out row so we can render participant
   *  chips without a join back to the primary table. Distinct PEOPLE,
   *  not sessions: rejoins used to each append an entry, which is how one
   *  2-person DM channel rendered 2, 3, 4, 5, 6 and 7 👥 in one evening. */
  participantCount?: number;
  /** Denormalized identities from the fan-out row. `displayName` is the
   *  whole point — without it the UI fell back to splitting raw userIds
   *  out of the `dm:` lobby string and rendered "dev-e2e-bob-uo0cpk". */
  participants?: Array<{ userId: string; displayName?: string }>;
}

/** One row's people, as `{ id, name }`, names preferred over raw ids. */
interface RecordingPerson {
  id: string;
  name: string;
}

/**
 * Who was in this recording, as displayable people.
 *
 * The API's `participants[]` is authoritative and carries display names.
 * The `dm:` lobby string is the LAST resort — it only ever held raw
 * userIds, so using it when names were available (which is what this page
 * did) is how "DM · dev-bob & dev-hank" and `dev-e2e-bob-uo0cpk` chips
 * reached the screen.
 */
function peopleOf(r: RecordingSummary | null): RecordingPerson[] {
  if (!r) return [];
  const named = (r.participants ?? []).filter((p) => p?.userId);
  if (named.length > 0) {
    return named.map((p) => ({ id: p.userId, name: p.displayName || p.userId }));
  }
  return deriveDmParticipantIds(r.lobbyName).map((id) => ({ id, name: id }));
}

/**
 * `dm:userA:userB` → ['userA', 'userB']. Fallback only, for rows written
 * before the API denormalized identities onto the fan-out index. Returns
 * [] for non-DM lobbies (room:, doc:, global, etc.).
 */
function deriveDmParticipantIds(lobbyName: string): string[] {
  if (!lobbyName || !lobbyName.startsWith('dm:')) return [];
  return lobbyName
    .slice(3)
    .split(':')
    .filter((s) => s.length > 0);
}

/** `m:ss` above a minute, `Ns` below — matches the player's own timeline. */
function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

interface PlaybackResponse {
  playlistUrl: string;
  token: string | null;
  expiresAt: string | null;
}

const PLATFORM_API_URL =
  (import.meta as any).env?.VITE_PLATFORM_API_URL ?? '/api';

export function RecordingsPage() {
  const { idToken } = useIdentityContext();
  const { recordingId: routeRecordingId } = useParams<{ recordingId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  // W6 — per-room filter. When `?room=<slug>` is present, fetch only
  // recordings produced inside `room:<slug>`. Otherwise the default
  // user-scoped fetch is unchanged.
  const roomSlug = searchParams.get('room');

  const [items, setItems] = useState<RecordingSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  // Bumped by the Retry button — re-runs the list fetch effect. Without it a
  // failed fetch was terminal: bare "Failed to fetch" text, no way back
  // short of a full reload. Mirrors the rooms page's Retry pattern.
  const [listReloadTick, setListReloadTick] = useState(0);
  const retryList = useCallback(() => setListReloadTick((t) => t + 1), []);
  const [playback, setPlayback] = useState<PlaybackResponse | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [currentTimeMs, setCurrentTimeMs] = useState<number | null>(null);
  // The player's OWN duration, once <video> has metadata. The metadata
  // card used to read "Duration: 18s" while the timeline directly above it
  // read 0:08 / 0:08 — one screen contradicting itself. The server-side
  // number is now media-derived and close, but the loaded file is the last
  // word on its own length, so prefer it whenever we have it.
  const [playedDurationSec, setPlayedDurationSec] = useState<number | null>(null);

  // List fetch
  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    setIsLoading(true);
    setListError(null);
    const listUrl = roomSlug
      ? `${PLATFORM_API_URL}/api/recordings?limit=50&lobbyName=${encodeURIComponent(`room:${roomSlug}`)}`
      : `${PLATFORM_API_URL}/api/recordings?limit=50`;
    fetch(listUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { items: RecordingSummary[]; cursor: string | null };
      })
      .then((data) => {
        if (cancelled) return;
        setItems(data.items ?? []);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setListError(e?.message ?? String(e));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => { cancelled = true; };
  }, [idToken, roomSlug, listReloadTick]);

  // Auto-select the route's recordingId, else first item.
  const selectedId = useMemo(() => {
    if (routeRecordingId) return routeRecordingId;
    return items[0]?.recordingId ?? null;
  }, [routeRecordingId, items]);

  const transcript = useTranscript(selectedId, idToken);

  const selected = useMemo(
    () => items.find((r) => r.recordingId === selectedId) ?? null,
    [items, selectedId],
  );
  // Captured in-call reactions, offset-mapped for replay over the player.
  const playbackReactions = usePlaybackReactions(selected, idToken);

  // Playback token + URL fetch (initial mount + playback-token expiry info)
  useEffect(() => {
    if (!idToken || !selected) {
      setPlayback(null);
      return;
    }
    let cancelled = false;
    setPlaybackError(null);
    fetch(
      `${PLATFORM_API_URL}/api/recordings/${selected.recordingId}/playback-token`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      },
    )
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as PlaybackResponse;
      })
      .then((data) => {
        if (cancelled) return;
        setPlayback(data);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setPlaybackError(e?.message ?? String(e));
      });
    return () => { cancelled = true; };
  }, [idToken, selected]);

  // Auto-refresh the composed URL on error or every 30 minutes.
  // `useComposedUrlRefresh` re-POSTs to playback-token to re-derive a
  // fresh URL from the live cluster config, handling both presigned-URL
  // TTL expiry and cluster-hostname rotation without any user action.
  const {
    resolvedUrl: refreshedComposedUrl,
    isRefreshing: isUrlRefreshing,
    refreshError: urlRefreshError,
    refresh: triggerUrlRefresh,
  } = useComposedUrlRefresh({
    recordingId: selected?.recordingId ?? null,
    idToken,
  });

  // The active playback URL: prefer the auto-refreshed resolved URL
  // (which is always fresh from the cluster), then fall back to the
  // playback-token response, then the static composedUrl from the list
  // row (which may be stale if the cluster hostname has rotated).
  const activePlaybackUrl =
    refreshedComposedUrl ?? playback?.playlistUrl ?? selected?.composedUrl ?? null;

  // Handler passed to <RecordingPlayer onError>. Triggers an immediate
  // URL re-resolution so the next <video src> assignment carries a fresh
  // URL rather than retrying the expired/403-ing one.
  const onVideoError = useCallback(
    (_err: Error) => {
      triggerUrlRefresh();
    },
    [triggerUrlRefresh],
  );

  const onSelect = useCallback(
    (id: string) => {
      navigate(`/recordings/${id}`, { replace: false });
    },
    [navigate],
  );

  // Reset the player-reported duration whenever the selection changes, so
  // a newly selected recording can never inherit the previous one's length.
  useEffect(() => {
    setPlayedDurationSec(null);
  }, [selectedId]);

  const onLoadedMetadata = useCallback((durationSec: number) => {
    // Live/unbounded streams report Infinity; a not-yet-parsed moov
    // reports NaN. Neither is a duration — keep the server's number.
    if (Number.isFinite(durationSec) && durationSec > 0) {
      setPlayedDurationSec(durationSec);
    }
  }, []);

  const selectedPeople = useMemo(() => peopleOf(selected), [selected]);

  // What the metadata card renders. Player truth wins; the server's
  // media-derived duration covers the window before metadata loads and the
  // case where playback never starts.
  const displayedDurationSec =
    playedDurationSec ?? (selected ? selected.durationMs / 1000 : null);

  // Dedup by recordingId. The fan-out table writes one row per participant,
  // and a multi-party call produces multiple participant-index rows that all
  // point at the same recordingId — listByUser would return duplicates for
  // anything you participated in alongside others. Suppress the React
  // duplicate-key warning by collapsing to the latest entry per recordingId.
  // LVS RecordingManager emits thumbnailUrl as a RELATIVE path
  // (`/api/channels/:arn/recordings/:id/thumbnail.jpg`) when the
  // backend is LocalBackend (file:// can't be loaded by the browser).
  // Prepend VITE_VIDEO_ENDPOINT so it resolves against the LVS pod.
  // S3/etc backends return absolute URLs — leave those untouched.
  const VIDEO_ENDPOINT =
    (import.meta as { env?: { VITE_VIDEO_ENDPOINT?: string } }).env
      ?.VITE_VIDEO_ENDPOINT ?? '';
  const resolveThumbUrl = (u?: string): string | undefined => {
    if (!u) return undefined;
    if (/^https?:\/\//i.test(u)) return u;
    if (u.startsWith('/')) return VIDEO_ENDPOINT + u;
    return undefined; // legacy file:// — drop so card renders fallback
  };

  /**
   * Friendly label for the list row. DMs get "DM · Bob Martinez & Hank
   * Hill" — display names when the API knows them, raw ids only when it
   * doesn't; rooms get "#slug"; everything else (doc:, global hangouts)
   * shows the raw lobby name.
   */
  const labelFor = (r: RecordingSummary): string => {
    const lobbyName = r.lobbyName;
    if (!lobbyName) return '—';
    if (lobbyName.startsWith('dm:')) {
      const names = peopleOf(r).map((p) => p.name);
      if (names.length === 2) return `DM · ${names[0]} & ${names[1]}`;
      // "1 person", not "1 people" — a ghost row with a single known
      // participant used to render "DM · 1 people".
      if (names.length === 1) return `DM · ${names[0]}`;
      if (names.length > 2) return `DM · ${names.length} people`;
      return 'DM';
    }
    if (lobbyName.startsWith('room:')) return `#${lobbyName.slice(5)}`;
    return lobbyName;
  };

  const listShape: RecordingListItem[] = useMemo(() => {
    const seen = new Map<string, RecordingSummary>();
    for (const r of items) seen.set(r.recordingId, r);
    return Array.from(seen.values()).map((r) => ({
      id: r.recordingId,
      startIso: r.startedAt,
      endIso: r.endedAt,
      durationSec: Math.max(0, Math.floor(r.durationMs / 1000)),
      label: labelFor(r),
      thumbnailUrl: resolveThumbUrl(r.thumbnailUrl),
      participantCount: r.participantCount,
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // Sticky user preference for transcribing future calls. Read+write
  // through localStorage so the toggle survives reloads without a new
  // platform-api endpoint. Refactor to a real user-prefs surface when
  // we have one.
  const [transcribePref, setTranscribePref] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage?.getItem('lvs:transcribe') === '1';
  });
  const onToggleTranscribe = useCallback((next: boolean) => {
    setTranscribePref(next);
    try {
      if (next) window.localStorage.setItem('lvs:transcribe', '1');
      else window.localStorage.removeItem('lvs:transcribe');
    } catch { /* private-mode storage refusal — fall through */ }
  }, []);

  return (
    <div className="flex flex-col h-full bg-[var(--color-surface)] text-[var(--color-text-primary)]">
      <div className="px-6 py-4 border-b border-[var(--color-border)]">
        <PageHeader
          title={roomSlug ? `Recordings · #${roomSlug}` : 'Past Calls'}
          description={
            roomSlug
              ? 'Recordings from this room.'
              : 'Recordings of calls you participated in. Click one to play it back.'
          }
          actions={
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={transcribePref}
                  onChange={(e) => onToggleTranscribe(e.target.checked)}
                  className="h-4 w-4 rounded border-[var(--color-border)]"
                />
                <span>Transcribe future calls</span>
              </label>
              {roomSlug && (
                <Link
                  to="/recordings"
                  className="text-sm text-[var(--color-accent)] hover:underline"
                >
                  Clear filter
                </Link>
              )}
            </div>
          }
        />
      </div>
      <div className="flex-1 flex min-h-0">
        <aside className="w-[340px] shrink-0 overflow-y-auto px-4 py-4 border-r border-[var(--color-border)]">
          {listError && !isLoading && (
            <div
              role="alert"
              data-testid="recordings-list-error"
              className="mb-3 px-3 py-2 text-sm text-rose-500 bg-rose-500/10 border border-rose-500/30 rounded-md flex items-center justify-between gap-3"
            >
              <span className="truncate">
                Couldn&apos;t load recordings: {listError}
              </span>
              <button
                type="button"
                data-testid="recordings-list-retry"
                onClick={retryList}
                className="text-rose-400 hover:text-rose-300 underline text-xs"
              >
                Retry
              </button>
            </div>
          )}
          <RecordingList
            recordings={listShape}
            selectedId={selectedId ?? undefined}
            onSelect={onSelect}
            loading={isLoading}
            emptyState={
              listError ? (
                <span className="text-red-400">Recordings unavailable — use Retry above.</span>
              ) : (
                'No recordings yet. End a call and check back here.'
              )
            }
          />
        </aside>
        <main className="flex-1 min-w-0 overflow-y-auto p-6 flex flex-col gap-4">
          {selected ? (
            <>
              <div className="relative">
                <RecordingPlayer
                  // Prefer the auto-refreshed URL from useComposedUrlRefresh
                  // (re-derived on mount + every 30 min + on <video> error),
                  // then the playback-token response, then the static list-row
                  // composedUrl (may be stale after cluster hostname rotation).
                  playlistUrl={activePlaybackUrl}
                  autoPlay
                  onLoadedMetadata={onLoadedMetadata}
                  onTimeUpdate={(t) => setCurrentTimeMs(t * 1000)}
                  onError={onVideoError}
                />
                {playbackReactions.length > 0 && (
                  <PlaybackReactionsLayer
                    reactions={playbackReactions}
                    currentTimeMs={currentTimeMs ?? 0}
                  />
                )}
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-black/20 px-4 py-3 text-sm flex flex-col gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  {selected.lobbyName?.startsWith('dm:') && (
                    <Chip tone="purple" size="sm" data-testid="recording-dm-badge">
                      DM
                    </Chip>
                  )}
                  {selected.lobbyName?.startsWith('room:') && (
                    <Chip tone="info" size="sm">Room</Chip>
                  )}
                  {selected.composedUrl && (
                    <Chip tone="success" size="sm" title="Composed grid playback">
                      Composed
                    </Chip>
                  )}
                  <span className="font-medium ml-1">
                    {labelFor(selected)}
                  </span>
                </div>
                {/* Participant strip. Names come from the API's
                    `participants[]`; the `dm:` lobby split is only a
                    fallback for rows that predate the denormalization. */}
                {(() => {
                  if (selectedPeople.length > 0) {
                    return (
                      <div
                        className="flex items-center gap-2 flex-wrap"
                        data-testid="recording-participants"
                      >
                        <PresenceAvatars
                          users={selectedPeople.map((p) => ({ id: p.id, name: p.name }))}
                          size={20}
                        />
                        <span className="text-xs text-[var(--color-text-secondary)]">
                          {selectedPeople.map((p) => p.name).join(', ')}
                        </span>
                      </div>
                    );
                  }
                  if (typeof selected.participantCount === 'number' && selected.participantCount > 0) {
                    return (
                      <div className="text-xs text-[var(--color-text-secondary)]">
                        {selected.participantCount} participant{selected.participantCount === 1 ? '' : 's'}
                      </div>
                    );
                  }
                  return null;
                })()}
                <div className="flex items-center gap-4 flex-wrap">
                  <div>
                    <span className="text-[var(--color-text-secondary)]">Started: </span>
                    <span className="font-medium">
                      {new Date(selected.startedAt).toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--color-text-secondary)]">Duration: </span>
                    <span className="font-medium" data-testid="recording-duration">
                      {displayedDurationSec == null
                        ? '—'
                        : formatDuration(displayedDurationSec)}
                    </span>
                  </div>
                  {isUrlRefreshing && (
                    <div className="ml-auto text-xs text-[var(--color-text-secondary)]" data-testid="url-refreshing">
                      Refreshing URL…
                    </div>
                  )}
                  {!isUrlRefreshing && playback?.expiresAt && (
                    <div className="ml-auto text-xs text-[var(--color-text-secondary)]">
                      URL refreshes every 30 min
                    </div>
                  )}
                </div>
                {urlRefreshError && (
                  <div className="mt-1 text-amber-400 text-xs" data-testid="url-refresh-error">
                    URL refresh failed: {urlRefreshError} — retrying on next error
                  </div>
                )}
                {playbackError && (
                  <div className="mt-1 text-red-400 text-xs">{playbackError}</div>
                )}
              </div>
              <SummaryPanel
                status={transcript.status}
                markdown={transcript.summaryMarkdown}
                errorMessage={transcript.errorMessage ?? undefined}
              />
              <TranscriptPanel
                status={transcript.status}
                segments={transcript.segments ?? undefined}
                currentTimeMs={currentTimeMs}
                errorMessage={transcript.errorMessage ?? undefined}
              />
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[var(--color-text-secondary)] text-sm">
              {isLoading ? 'Loading…' : 'Select a recording from the list to play it back.'}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

export default RecordingsPage;
