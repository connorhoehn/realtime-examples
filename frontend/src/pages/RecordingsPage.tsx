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
import { Banner, Button, Chip, PageHeader, PresenceAvatars, useToastOptional } from '@connorhoehn/ui-components';
import { RecordingExpiryDialog } from '@connorhoehn/ui-components/video';
import { setRecordingExpiry } from '../hooks/useRecordingCards';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useTranscript, summaryPanelStatus, formatWaited } from '../hooks/useTranscript';
import { useComposedUrlRefresh } from '../hooks/useComposedUrlRefresh';
import { usePlaybackReactions } from '../hooks/usePlaybackReactions';
import { RecordingMediaNotice } from '../components/recordings/RecordingMediaNotice';
import { ComposeStatusChip } from '../components/recordings/ComposeStatusChip';
import { isDmLobby } from '@connorhoehn/realtime-modules/call';
import { AskTranscriptColumn } from '../components/recordings/AskTranscriptColumn';
import { parseWorkGraphAskInRecordings } from '../chat/workGraphPanel';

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
  /** LVS's own word for what happened to this recording's media. Both list
   *  endpoints project it now; before that it never left the server, which
   *  is why the row badge below could not fire. */
  composeStatus?: 'queued' | 'running' | 'ok' | 'degraded' | 'failed' | 'skipped';
  /** ISO when the row's ttl drops it; null when it is kept until deleted. */
  expiresAt?: string | null;
}

/**
 * LVS's six compose states, in the three a reader actually needs.
 *
 * `degraded` is READY, not failed. The grade came from comparing output
 * length against wall-clock while the windowed pipeline deliberately drops
 * dead air, so every call somebody left early got marked down — the file
 * exists and plays. Rendering it red would retire a pile of perfectly good
 * recordings on a technicality.
 *
 * `skipped` sits with `failed`, not with `processing`: both mean there will
 * never be anything to play, and the difference between "compose failed" and
 * "compose never ran" is an operator's question, not a viewer's.
 *
 * An ABSENT status is `ready` — the same tolerance `isRecordingPlayable`
 * applies, and for the same reason: rows predating the field are real
 * recordings, and hiding a working one behind a badge is the worse error.
 */
function rowStatus(
  composeStatus?: RecordingSummary['composeStatus'],
): 'ready' | 'processing' | 'failed' {
  switch (composeStatus) {
    case 'queued':
    case 'running':
      return 'processing';
    case 'failed':
    case 'skipped':
      return 'failed';
    default:
      return 'ready';
  }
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
 * [] for non-DM lobbies (room:, doc:, global, etc.) — and also for hashed
 * `dmg:` groups, which ARE DMs but whose members the name cannot reveal. Use
 * isDmLobby, never a non-empty result here, to ask whether a lobby is a DM.
 */
function deriveDmParticipantIds(lobbyName: string): string[] {
  if (!lobbyName || !lobbyName.startsWith('dm:')) return [];
  return lobbyName
    .slice(3)
    .split(':')
    .filter((s) => s.length > 0);
}

/** Sortable start instant; 0 when the row has none we can read. */
function startedAtMs(r: RecordingSummary): number {
  const t = Date.parse(r.startedAt ?? '');
  return Number.isFinite(t) ? t : 0;
}

/** `m:ss` above a minute, `Ns` below — matches the player's own timeline. */
function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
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

  // Arrived from "Ask" on a transcript node in someone's activity graph. The
  // link carries which transcript, which scope, which conversation the answer
  // belongs to and a drafted question — none of it a grant; see the column.
  const askRequest = useMemo(() => parseWorkGraphAskInRecordings(searchParams), [searchParams]);

  const [items, setItems] = useState<RecordingSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  // Bumped by the Retry button — re-runs the list fetch effect. Without it a
  // failed fetch was terminal: bare "Failed to fetch" text, no way back
  // short of a full reload. Mirrors the rooms page's Retry pattern.
  const [listReloadTick, setListReloadTick] = useState(0);
  const retryList = useCallback(() => setListReloadTick((t) => t + 1), []);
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

  // Newest first, always.
  //
  // The user-scoped list arrives ordered (a DDB Query with
  // ScanIndexForward: false on the fan-out index). The room-scoped one does
  // NOT: `listByLobbyName` is a Scan with a lobbyName filter, and its own
  // docblock says results come back "in whatever order DDB Scan yields —
  // callers that need recency-ordering should sort client-side". Nobody was
  // sorting. So the one view built for the question "I missed the broadcast,
  // where is it?" put the answer in an arbitrary position, and — because
  // selection defaults to `items[0]` — opened an arbitrary recording.
  //
  // Sorting here rather than only in `listShape` so the list, the default
  // selection and the row order can never disagree.
  const ordered = useMemo(
    // A row with no parseable startedAt sorts to the bottom rather than
    // poisoning the comparator with NaN, which in V8 leaves the array in an
    // arbitrary order — the exact failure this sort exists to remove.
    () => [...items].sort((a, b) => startedAtMs(b) - startedAtMs(a)),
    [items],
  );

  // Auto-select the route's recordingId, else the most recent item.
  const selectedId = useMemo(() => {
    if (routeRecordingId) return routeRecordingId;
    return ordered[0]?.recordingId ?? null;
  }, [routeRecordingId, ordered]);

  const transcript = useTranscript(selectedId, idToken);

  // The transcript panels' in-flight copy ("Generating transcript and
  // summary. Long recordings may take several minutes.") is a promise, and
  // this page had no way of taking it back. `useTranscript` stops asking —
  // on the server's `terminal` flag, or on its own attempt ceiling — and
  // nothing rendered that fact, so a recording whose job nothing ever picked
  // up sat under a pulsing "processing" dot for as long as the tab stayed
  // open. That is the exact shape of failure this surface has a bad history
  // with, and the pipeline being merely absent does not excuse it: locally
  // the message-queue and the transcription worker do not run at all, so
  // *every* recording lands here.
  //
  // Once we have stopped polling we say so, name what we know, and offer the
  // one action that could change the answer.
  //
  // Two ways to learn the same thing, and only one of them used to be
  // checked. The server answers `status: 'stalled'` when a job has been
  // pending past the stall window — but the hook has to hand that to the
  // panels as 'failed', because 'stalled' is not one of the five statuses
  // they understand. So this condition, which looked for a still-pending
  // status, was never true on the case it was written for: the banner
  // below could only ever fire on the hook's own poll ceiling. Ask the
  // hook directly instead, and keep the ceiling as the second arm.
  const transcriptStalled =
    transcript.stalled ||
    (transcript.stoppedPolling &&
      (transcript.status === 'pending' || transcript.status === 'processing'));

  // Ready, and genuinely nothing in it. A silent or music-only call
  // produces a valid transcript with zero segments, and an empty
  // TranscriptPanel under a "ready" heading reads as a page that failed to
  // load rather than a call in which nobody spoke. Say which it is.
  const transcriptEmpty =
    transcript.status === 'ready' && (transcript.segments?.length ?? 0) === 0;
  const transcriptPendingMessage = transcriptStalled
    ? 'No transcript has arrived, and we have stopped waiting for one. '
      + 'The job was accepted but nothing has picked it up — the transcription '
      + 'worker is most likely not running. This will not resolve on its own.'
    : undefined;

  // How long the job has actually been sitting there, on the server's own
  // clock (`waitedFrom` = when it last saw the job move; see the hook).
  //
  // The banner used to have no number, which was at least honest. The
  // temptation was to fill the gap from `endedAt` — the only timestamp
  // this page already had — and that is wrong in exactly the case worth
  // reporting: a job re-queued today against a month-old recording would
  // have been announced as "waiting for 31 days". Take the server's
  // number or print none.
  const stalledWaitedLabel = formatWaited(transcript.waitedFrom);

  // The summary is a second job over the transcript, and it fails on its
  // own. A ready transcript with a failed summary is NOT a failed
  // recording — the transcript below is complete and readable — so the
  // transcript panel is left entirely alone and only this panel changes.
  //
  // 'none' is not a failure either: it means no summary was ever produced
  // (the "no audible legs" branch, and rows predating summarisation). It
  // used to arrive as the server's placeholder sentence rendered inside a
  // panel headed "Summary", which reads as a summary that came out badly.
  const summaryStatus = summaryPanelStatus(transcript.status, transcript.summaryStatus);

  const summaryErrorMessage = transcript.summaryFailed
    ? (transcript.summaryError
        ? `Summarising this transcript failed: ${transcript.summaryError}. `
        : 'Summarising this transcript failed. ')
      + 'The transcription itself succeeded — the full transcript is below '
      + 'and is unaffected.'
    : (transcript.errorMessage ?? undefined);

  // A deep-linked recording that is not in the list we fetched.
  //
  // Fixing the API's bounded lookup was necessary and not sufficient: this
  // page derived `selected` purely from `items`, and `items` is one page of
  // 50. So /recordings/<id> for anything older than the user's 50 most
  // recent rendered an EMPTY right-hand pane — no player, no error, no
  // explanation — even after the API started answering 200 for it. The list
  // is a convenience; the URL is the request, and it deserves an answer of
  // its own.
  const [deepLinked, setDeepLinked] = useState<RecordingSummary | null>(null);
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
  const inList = useMemo(
    () => ordered.some((r) => r.recordingId === routeRecordingId),
    [ordered, routeRecordingId],
  );
  useEffect(() => {
    // Only once the list has settled, so a normal selection doesn't fire a
    // redundant detail fetch during the list's own load.
    if (!idToken || !routeRecordingId || isLoading || inList) {
      setDeepLinked(null);
      setDeepLinkError(null);
      return;
    }
    let cancelled = false;
    fetch(`${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(routeRecordingId)}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? 'not-found' : `HTTP ${res.status}`);
        return (await res.json()) as RecordingSummary;
      })
      .then((d) => { if (!cancelled) { setDeepLinked(d); setDeepLinkError(null); } })
      .catch((e: unknown) => {
        if (cancelled) return;
        setDeepLinked(null);
        setDeepLinkError(e instanceof Error ? e.message : String(e));
      });
    return () => { cancelled = true; };
  }, [idToken, routeRecordingId, isLoading, inList]);

  const selected = useMemo(
    () => ordered.find((r) => r.recordingId === selectedId) ?? deepLinked,
    [ordered, selectedId, deepLinked],
  );
  // Captured in-call reactions, offset-mapped for replay over the player.
  const playbackReactions = usePlaybackReactions(selected, idToken);

  // One request for the playback state, not two.
  //
  // This page used to POST /playback-token itself AND mount
  // `useComposedUrlRefresh`, which POSTs the same endpoint — two identical
  // requests per selection, whose answers could disagree. The hook is now
  // the single source: it re-derives the URL from live cluster config
  // (handling presigned-URL expiry and hostname rotation), and carries the
  // media state that decides whether there is anything to show at all.
  const {
    resolvedUrl: refreshedComposedUrl,
    isRefreshing: isUrlRefreshing,
    refreshError: urlRefreshError,
    refresh: triggerUrlRefresh,
    mediaState,
    composeStatus,
    expiresAt: playbackExpiresAt,
    gaveUpWaiting,
    notePlaybackFailure,
    isRetryingPlayback,
    playbackFailed,
    accessDenied,
  } = useComposedUrlRefresh({
    recordingId: selected?.recordingId ?? null,
    idToken,
  });

  // Prefer the freshly resolved URL; fall back to the list row's stored
  // composedUrl only while the first resolution is in flight.
  //
  // Never when the server REFUSED. The room-scoped list carries
  // `composedUrl` on every row it returns, so falling back on a 404 would
  // hand the player a stored URL for a recording the API had just declined
  // to mint a token for — reaching around the gate rather than reporting it.
  const activePlaybackUrl = accessDenied
    ? null
    : refreshedComposedUrl ?? selected?.composedUrl ?? null;

  // A <video> error is no longer proof of anything permanent. LVS composes
  // in the background, so there is a real window where the file has not
  // landed yet and a 404 just means "early". The hook retries on a doubling
  // backoff and only calls it a failure once that budget is spent.
  const onVideoError = useCallback(
    (_err: Error) => {
      notePlaybackFailure();
    },
    [notePlaybackFailure],
  );

  // What the media area should show. `playable` earns the player; the other
  // states earn an explanation. While a retry is pending we say "still
  // processing" rather than "broken", because that is what it usually is.
  const shownMediaState = accessDenied
    ? 'unavailable'
    : playbackFailed
    ? 'unavailable'
    : isRetryingPlayback
      ? 'processing'
      : mediaState;
  const showPlayer = shownMediaState === 'playable' && activePlaybackUrl;

  // Selecting a row must not change what the list is showing.
  //
  // Two things were wrong here. The path was the PRE-consolidation
  // `/recordings/:id`, which App.tsx serves with a redirect to
  // `/social/recordings/:id` — a working but pointless extra hop. And
  // neither the old path nor the redirect carried the query string, so
  // clicking any row in `/social/recordings?room=lounge` dropped `?room=`:
  // the header reverted from "Recordings · #lounge" to "Past Calls" and the
  // list silently refetched as the caller's own recordings. The one view
  // built for "I missed the broadcast in this room" could not survive a
  // single click.
  const search = searchParams.toString();
  const onSelect = useCallback(
    (id: string) => {
      navigate(
        { pathname: `/social/recordings/${id}`, search: search ? `?${search}` : '' },
        { replace: false },
      );
    },
    [navigate, search],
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
    if (isDmLobby(lobbyName)) {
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
    for (const r of ordered) seen.set(r.recordingId, r);
    return Array.from(seen.values()).map((r) => ({
      id: r.recordingId,
      startIso: r.startedAt,
      endIso: r.endedAt,
      durationSec: Math.max(0, Math.floor(r.durationMs / 1000)),
      label: labelFor(r),
      thumbnailUrl: resolveThumbUrl(r.thumbnailUrl),
      participantCount: r.participantCount,
      // RecordingRow has rendered a Processing / Failed badge off this prop
      // the whole time. It was dead code, because the API never sent a
      // compose status and nothing here passed one — so a recording whose
      // ffmpeg job failed looked exactly like one that plays.
      status: rowStatus(r.composeStatus),
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered]);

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
                  to="/social/recordings"
                  className="text-sm text-accent-fg hover:underline"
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
          {/* Banner, not a hand-rolled div: `text-rose-500 bg-rose-500/10
              border-rose-500/30` were all absent from the library's compiled
              CSS (frontend/scripts/check-uic-classes.mjs), and this app has no
              Tailwind build of its own — so the one element on the page whose
              job is to look alarming rendered as plain unstyled text. */}
          {listError && !isLoading && (
            <div className="mb-3">
              <Banner
                variant="error"
                layout="stacked"
                title="Couldn’t load recordings"
                data-testid="recordings-list-error"
              >
                {listError}{' '}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={retryList}
                  data-testid="recordings-list-retry"
                >
                  Retry
                </Button>
              </Banner>
            </div>
          )}
          <RecordingList
            recordings={listShape}
            selectedId={selectedId ?? undefined}
            onSelect={onSelect}
            loading={isLoading}
            emptyState={
              listError ? (
                <span className="text-[var(--color-danger)]">Recordings unavailable — use Retry above.</span>
              ) : roomSlug ? (
                // NOT "end a call and check back": a call in a ROOM is
                // recorded only when that room has recording switched on, and
                // rooms are created with it off (HangoutRoomRepository
                // `settings.recordingEnabled`, defaulted false; the toggle is
                // on RoomAdminPage). Someone who had just ended several calls
                // in such a room was told to go and do the thing they had
                // already done, with nothing to show for it either time — the
                // same false promise as telling a viewer to keep waiting for a
                // broadcast that has finished.
                <span data-testid="recordings-empty-room">
                  Nothing has been recorded in #{roomSlug}. A call in a room is
                  only recorded when the room has recording switched on, and
                  rooms start with it off — a room admin can turn it on under
                  Manage&nbsp;#{roomSlug}.
                </span>
              ) : (
                // The room rule is NOT the universal rule, and stating it as
                // one sent people to check a setting that had nothing to do
                // with their empty list. DM and ad-hoc calls default to
                // recording ON (platform-api routes/videoSessions.ts, which
                // only forwards `recordingEnabled` for room joins), so an
                // empty Past Calls list for someone whose calls were all DMs
                // means something else entirely — most often that they have
                // not been in a recorded call, or that this list is scoped to
                // calls they personally attended.
                <span data-testid="recordings-empty-all">
                  No recordings yet. This list only holds calls you were in.
                  DMs and ad-hoc calls are recorded by default; a call in a
                  room is recorded only when that room has recording switched
                  on, which rooms start without.
                </span>
              )
            }
          />
        </aside>
        <main className="flex-1 min-w-0 overflow-y-auto p-6 flex flex-col gap-4">
          {selected ? (
            <>
              {/* The player only gets mounted when there is something for it
                  to play. Handing it a URL regardless — which is what the
                  API's `?? 'composed.mp4'` fallback made unavoidable — is how
                  "still processing", "nothing was ever recorded" and a real
                  decode failure all arrived on screen as "Playback error." */}
              {showPlayer ? (
                <div className="relative">
                  <RecordingPlayer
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
              ) : (
                <div className="rounded-lg border border-[var(--color-border)]">
                  <RecordingMediaNotice
                    mediaState={shownMediaState}
                    composeStatus={composeStatus}
                    // Only a spent retry budget counts as a failure. Anything
                    // short of that is still "give it a moment".
                    playbackFailed={playbackFailed}
                    // Checked before requestError inside the notice: a 404
                    // is an answer, and offering Retry under it would be a
                    // button that can only produce the same 404.
                    accessDenied={accessDenied}
                    requestError={urlRefreshError}
                    onRetry={triggerUrlRefresh}
                    isRetrying={isUrlRefreshing}
                  />
                  {gaveUpWaiting && shownMediaState === 'processing' && (
                    <div
                      className="px-4 pb-4 text-center text-xs text-[var(--color-text-secondary)]"
                      data-testid="recording-compose-gave-up"
                    >
                      We&apos;ve stopped checking automatically — this is taking
                      longer than compose usually does.{' '}
                      <button
                        type="button"
                        onClick={triggerUrlRefresh}
                        className="underline text-accent-fg"
                      >
                        Check again
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-sm flex flex-col gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  {isDmLobby(selected.lobbyName) && (
                    <Chip tone="purple" size="sm" data-testid="recording-dm-badge">
                      DM
                    </Chip>
                  )}
                  {selected.lobbyName?.startsWith('room:') && (
                    <Chip tone="info" size="sm">Room</Chip>
                  )}
                  {/* Was a green "Composed" chip gated on `composedUrl`,
                      which the LVS webhook never populates — so it was
                      permanently absent and its absence meant nothing. The
                      real state has six values and four of them are the
                      difference between "wait" and "never". */}
                  <ComposeStatusChip status={composeStatus} />
                  <span className="font-medium ml-1">
                    {labelFor(selected)}
                  </span>
                  <span className="ml-auto flex items-center gap-2">
                    <RecordingExpiryControl
                      recordingId={selected.recordingId}
                      expiresAt={selected.expiresAt}
                      idToken={idToken}
                      onChanged={(expiresAt) =>
                        setItems((prev) => prev.map((r) => (r.recordingId === selected.recordingId ? { ...r, expiresAt } : r)))
                      }
                    />
                    <ShareRecordingButton
                      recordingId={selected.recordingId}
                      idToken={idToken}
                    />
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
                  {!isUrlRefreshing && playbackExpiresAt && (
                    <div className="ml-auto text-xs text-[var(--color-text-secondary)]">
                      URL refreshes every 30 min
                    </div>
                  )}
                </div>
                {/* Only shown alongside a working player — when there is no
                    player, RecordingMediaNotice has already said this, with
                    a retry, in the space the video would have filled. */}
                {urlRefreshError && showPlayer && (
                  <div className="mt-1 text-warning-fg text-xs" data-testid="url-refresh-error">
                    URL refresh failed: {urlRefreshError} — retrying on next error
                  </div>
                )}
              </div>
              {/* The panels' own "processing" state is a pulsing dot and a
                  sentence about long recordings taking minutes — both of
                  which keep implying work is under way. When we have given
                  up asking, that has to be said out loud and in front of
                  them, not softened inside the panel body. */}
              {transcriptStalled && (
                <Banner
                  variant="warning"
                  layout="stacked"
                  title="Transcription hasn’t started"
                  data-testid="transcript-stalled"
                >
                  {/* The server's own clock, or no number at all — see
                      `formatWaited`. "No progress" rather than "queued":
                      `waitedFrom` is when the job last MOVED, which for a
                      job stuck in `processing` is not when it was queued. */}
                  {stalledWaitedLabel
                    ? `No progress on this job for ${stalledWaitedLabel}. `
                    : 'The job was accepted but nothing picked it up. '}
                  We&rsquo;ve stopped waiting — most likely the transcription
                  worker isn&rsquo;t running. This won&rsquo;t finish on its own.{' '}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={transcript.refresh}
                    data-testid="transcript-check-again"
                  >
                    Check again
                  </Button>
                </Banner>
              )}
              {transcriptEmpty && (
                <Banner
                  variant="info"
                  layout="stacked"
                  title="No speech in this recording"
                  data-testid="transcript-empty"
                >
                  The recording was transcribed successfully and contains no
                  spoken words — the call was silent, or no microphone audio
                  was captured. This is the finished answer, not a partial one.
                </Banner>
              )}
              {/* The summary carries its own status. When the transcript
                  is ready the two are independent: a failed summary paints
                  THIS panel red and leaves the transcript panel below
                  completely normal, because the transcript is fine.

                  Both panels are suppressed entirely when the server refused
                  the recording. The transcript route answers 404 for the
                  same reason playback-token does — you were not in that call
                  — and `useTranscript` maps 404 to 'idle', which the panel
                  renders as "Transcription was not enabled for this
                  recording." That is a confident claim about a recording we
                  were not allowed to look at, and it may well be false. The
                  notice above has already said the true thing. */}
              {!accessDenied && (
              <>
              <SummaryPanel
                status={summaryStatus}
                markdown={transcript.summaryFailed ? null : transcript.summaryMarkdown}
                errorMessage={summaryErrorMessage}
                pendingMessage={
                  transcript.status === 'ready'
                    ? 'The transcript is ready. Summarising it is still running.'
                    : transcriptPendingMessage
                }
                idleState={
                  transcript.status === 'ready'
                    ? 'No summary was generated for this recording. The transcript below is the complete record.'
                    // Transcript 'idle' is the 404 — nothing was ever
                    // transcribed. The library default here ("No summary
                    // generated for this recording.") reads as a second,
                    // independent thing that failed, when in fact the
                    // summary is a job over a transcript that does not
                    // exist. One cause, said once; the panel below carries
                    // the actionable half.
                    : transcript.status === 'idle'
                      ? 'A summary is written from the transcript, and this call was not transcribed — so there is nothing to summarise.'
                      : undefined
                }
              />
              {/* Deliberately reads only `transcript.*`. Whatever the
                  summary did, a ready transcript renders as a ready
                  transcript. */}
              <TranscriptPanel
                status={transcript.status}
                segments={transcript.segments ?? undefined}
                currentTimeMs={currentTimeMs}
                errorMessage={transcript.errorMessage ?? undefined}
                pendingMessage={transcriptPendingMessage}
                // 'idle' is the 404: no transcript was ever requested for
                // this call. The library's own wording ("Transcription was
                // not enabled for this recording.") is accurate and leaves
                // the reader nowhere — transcription is opt-in, off by
                // default, and the switch is a checkbox at the top of THIS
                // page. Say which, and say that it cannot be applied
                // backwards: there is no re-transcribe endpoint (the
                // recordings router has no such route), so a call that
                // happened without it is finished.
                idleState={
                  'Transcription was not requested for this call, so there is '
                  + 'nothing to show. It is off by default — tick “Transcribe '
                  + 'future calls” above and calls you start after that are '
                  + 'transcribed. It cannot be applied to a call that has '
                  + 'already happened.'
                }
              />
              </>
              )}
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[var(--color-text-secondary)] text-sm">
              {isLoading
                ? 'Loading…'
                : deepLinkError === 'not-found'
                  // The URL named a recording that does not exist, or one
                  // this account was not part of. Both answer 404 on
                  // purpose — see the recording:read policy.
                  ? 'That recording doesn’t exist, or you weren’t in that call.'
                  : deepLinkError
                    ? `Couldn’t open that recording: ${deepLinkError}`
                    : routeRecordingId
                      ? 'Opening that recording…'
                      : 'Select a recording from the list to play it back.'}
            </div>
          )}
        </main>
        {askRequest && (
          <AskTranscriptColumn
            ask={askRequest}
            {...(selected ? { recordingLabel: labelFor(selected) } : {})}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Mint a share link for a recording and put it on the clipboard.
 *
 * The endpoint behind this has existed, complete and participant-gated, with
 * no way to reach it from the app — see SharedRecordingPage's header. The one
 * thing worth noting here is that the API returns a RELATIVE `shareUrl`
 * (`/recordings/share/<token>`), which is correct of it — the service does not
 * know what host the app is served from — and useless to paste into a message.
 * The absolute URL is assembled here, where `window.location.origin` is known.
 */
function ShareRecordingButton({
  recordingId,
  idToken,
}: {
  recordingId: string;
  idToken: string | null;
}) {
  const [state, setState] = useState<'idle' | 'minting' | 'copied' | 'failed'>('idle');

  const mint = useCallback(async () => {
    setState('minting');
    try {
      const res = await fetch(
        `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/share`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({}),
        },
      );
      if (!res.ok) { setState('failed'); return; }
      const { shareUrl } = (await res.json()) as { shareUrl?: string };
      if (!shareUrl) { setState('failed'); return; }
      const absolute = new URL(shareUrl, window.location.origin).toString();
      try {
        await navigator.clipboard.writeText(absolute);
      } catch {
        // A denied clipboard permission must not read as a failed mint — the
        // link is real either way. Fall through to 'copied'; the text below
        // shows the URL so it can still be copied by hand.
      }
      setShareLink(absolute);
      setState('copied');
    } catch {
      setState('failed');
    }
  }, [recordingId, idToken]);

  const [shareLink, setShareLink] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-1" data-testid="recording-share">
      <Button
        size="sm"
        variant="secondary"
        onClick={mint}
        disabled={state === 'minting'}
        data-testid="recording-share-button"
      >
        {state === 'minting' ? 'Creating link…' : 'Copy share link'}
      </Button>
      {state === 'copied' && shareLink && (
        <span
          className="text-xs text-[var(--color-text-secondary)] break-all"
          data-testid="recording-share-link"
        >
          Anyone with this link can watch, no account needed: {shareLink}
        </span>
      )}
      {state === 'failed' && (
        <span
          className="text-xs text-[var(--color-danger-fg)]"
          data-testid="recording-share-failed"
        >
          Couldn&apos;t create a share link. Only people who were in the call can.
        </span>
      )}
    </div>
  );
}

export default RecordingsPage;

/**
 * "Set to expire <date> · Change" — the recording's expiry, and the dialog
 * that moves or removes it. The list row is updated in place on save so the
 * line does not lag the server.
 */
function RecordingExpiryControl({
  recordingId,
  expiresAt,
  idToken,
  onChanged,
}: {
  recordingId: string;
  expiresAt: string | null | undefined;
  idToken: string | null;
  onChanged: (expiresAt: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const toastApi = useToastOptional();
  const label = expiresAt === null
    ? 'Kept until deleted'
    : expiresAt
      ? `Set to expire ${new Date(expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
      : null;
  return (
    <>
      {label && <span className="text-xs text-text-tertiary" data-testid="recording-expiry-label">{label}</span>}
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="recording-expiry-change">
        {label ? 'Change' : 'Set expiry'}
      </Button>
      <RecordingExpiryDialog
        open={open}
        expiresAt={expiresAt}
        onClose={() => setOpen(false)}
        onSave={async (next) => {
          const saved = await setRecordingExpiry(idToken, recordingId, next);
          onChanged(saved);
          toastApi?.toast(saved ? 'Expiry updated.' : 'This recording will be kept until it is deleted.', { type: 'success' });
        }}
      />
    </>
  );
}
