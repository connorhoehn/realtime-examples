// frontend/src/components/recordings/RecordingMediaNotice.tsx
//
// What to show when there is no video to show.
//
// The player used to be handed a URL in every case, including the cases
// where nobody had any reason to think a file existed — the API's
// file-picking chain ended `?? 'composed.mp4'`. The browser 404'd, and
// <RecordingPlayer> reported the only thing it could see: "Playback error."
//
// Two words of blame for at least three unrelated situations. Of 941
// recordings, 11 have composed media; 220 are still queued behind a compose
// job, and 125 were skipped because the call was solo. Someone opening any
// of the other 930 got told they had broken something.
//
// So this component says which one it is. It reads `composeStatus` — LVS's
// own vocabulary for what its compose job did, surfaced end-to-end rather
// than translated into a private set of names on the way through — and
// renders the matching state from ui-components' shared primitives. All
// three paint from design tokens, so they read correctly in both themes;
// nothing here picks a colour.

import { EmptyState, ErrorState, LoadingState } from '@connorhoehn/ui-components/shared';

/** LVS's compose-job vocabulary, as served by platform-api. */
export type ComposeStatus =
  | 'queued'
  | 'running'
  | 'ok'
  | 'degraded'
  | 'failed'
  | 'skipped';

/**
 * What the API could establish about this recording's media. `playable`
 * means a file exists and its URL is real; the other two mean there is
 * nothing to play, and differ in whether that is temporary.
 */
export type RecordingMediaState = 'playable' | 'processing' | 'unavailable';

export interface RecordingMediaNoticeProps {
  mediaState: RecordingMediaState;
  composeStatus?: ComposeStatus;
  /**
   * The player was given a real URL for a file we had every reason to
   * believe existed, and still could not play it. This is the ONLY case
   * that is genuinely an error, and now the only case that says so.
   */
  playbackFailed?: boolean;
  /** Surfaced verbatim when the playback-token request itself failed. */
  requestError?: string | null;
  /**
   * The service answered 404/403. That is a settled answer, not a fault:
   * either the recording is gone, or the viewer was not in that call. It
   * has to come BEFORE `requestError`, which would otherwise report a
   * service that replied instantly as one we "couldn't reach", under a
   * Try again button that can only produce the same 404.
   */
  accessDenied?: boolean;
  onRetry?: () => void;
  isRetrying?: boolean;
}

/**
 * Renders nothing when the recording is playable and playing — the player
 * owns the frame in that case.
 */
export function RecordingMediaNotice({
  mediaState,
  composeStatus,
  playbackFailed,
  requestError,
  accessDenied,
  onRetry,
  isRetrying,
}: RecordingMediaNoticeProps) {
  // Answered, and refused. No retry: the answer is the same every time.
  if (accessDenied) {
    return (
      <EmptyState
        testId="recording-media-forbidden"
        icon="🔒"
        title="This recording isn't yours to play"
        description={
          'The service answered, and the answer was no. Either this '
          + 'recording has been deleted, or you were not in the call it came '
          + "from — playback is limited to the people who were there. "
          + 'Someone who was in the call can share what came out of it.'
        }
      />
    );
  }

  // A request that never returned a state at all. Distinct from the states
  // below: we don't know what this recording holds, because we couldn't ask.
  if (requestError) {
    return (
      <ErrorState
        testId="recording-media-request-error"
        title="Couldn't reach the recording service"
        description={`We couldn't ask what happened to this recording's video. ${requestError}`}
        actionLabel={onRetry ? (isRetrying ? 'Retrying…' : 'Try again') : undefined}
        onAction={onRetry}
      />
    );
  }

  if (playbackFailed) {
    return (
      <ErrorState
        testId="recording-playback-failed"
        title="This recording wouldn't play"
        description={
          'The file is there and we handed it to the player, but it came back '
          + 'unreadable. That usually means the upload was cut short. Trying '
          + 'again is worth one go — the link is re-derived each time.'
        }
        actionLabel={onRetry ? (isRetrying ? 'Retrying…' : 'Try again') : undefined}
        onAction={onRetry}
      />
    );
  }

  if (mediaState === 'processing') {
    return (
      <LoadingState
        testId="recording-media-processing"
        label="Still putting this recording together"
        description={
          'Everyone was recorded separately, and those pieces are being '
          + 'stitched into one video. Nothing is lost while you wait — check '
          + 'back in a minute or two.'
        }
      />
    );
  }

  if (mediaState === 'unavailable') {
    // Compose says it succeeded and yet there is nothing to play: the file
    // exists and holds no video. 306 recordings on disk are 28-byte
    // moov-less stubs from an old truncated-mux fault, and telling someone
    // "nobody was publishing" about one of those would be a new wrong
    // answer replacing the old one.
    if (composeStatus === 'ok' || composeStatus === 'degraded') {
      return (
        <EmptyState
          testId="recording-media-empty-file"
          icon="📼"
          title="This recording's video file is empty"
          description={
            'Compose finished and wrote a file, but the file contains no '
            + 'video — a fault in an older recording path that produced '
            + 'headers and nothing else. There is nothing here to recover, '
            + 'and nothing you can do differently.'
          }
        />
      );
    }
    // 'skipped' and 'failed' are both permanent and both mean "no file",
    // but they are not the same news and shouldn't read as the same news.
    if (composeStatus === 'failed') {
      return (
        <EmptyState
          testId="recording-media-compose-failed"
          icon="🎞️"
          title="This call's video couldn't be assembled"
          description={
            'The call happened and was recorded, but the step that combines '
            + "everyone's video into one file didn't finish, and there are no "
            + 'per-person files left to fall back on. The transcript below, if '
            + 'there is one, is unaffected.'
          }
        />
      );
    }
    return (
      <EmptyState
        testId="recording-media-none"
        icon="🎬"
        title="No video was captured for this call"
        description={
          "Nobody's camera or microphone was publishing while this call was "
          + 'recorded, so there is no file behind it. The call is real — the '
          + 'recording is empty.'
        }
      />
    );
  }

  return null;
}

export default RecordingMediaNotice;
