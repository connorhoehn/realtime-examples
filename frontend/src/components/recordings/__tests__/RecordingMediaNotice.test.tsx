// The whole point of this component is that four situations stop reading as
// one. These tests assert they stay apart.

import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { RecordingMediaNotice } from '../RecordingMediaNotice';

describe('RecordingMediaNotice', () => {
  it('renders nothing when the recording is playable — the player owns the frame', () => {
    const { container } = render(<RecordingMediaNotice mediaState="playable" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says a queued compose is still coming, and does not call it an error', () => {
    render(<RecordingMediaNotice mediaState="processing" composeStatus="queued" />);
    expect(screen.getByTestId('recording-media-processing')).toBeInTheDocument();
    // A spinner state, announced politely — not role=alert.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/still putting this recording together/i)).toBeInTheDocument();
  });

  it('says nothing was captured when compose was skipped with no media', () => {
    render(<RecordingMediaNotice mediaState="unavailable" composeStatus="skipped" />);
    expect(screen.getByTestId('recording-media-none')).toBeInTheDocument();
    expect(screen.getByText(/no video was captured/i)).toBeInTheDocument();
    // Not an error: the recording is intact, it is just empty.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a failed compose distinct from a call nobody recorded', () => {
    render(<RecordingMediaNotice mediaState="unavailable" composeStatus="failed" />);
    expect(screen.getByTestId('recording-media-compose-failed')).toBeInTheDocument();
    expect(screen.queryByTestId('recording-media-none')).not.toBeInTheDocument();
  });

  it('only calls it a playback failure once the retry budget is spent', () => {
    const onRetry = vi.fn();
    render(
      <RecordingMediaNotice
        mediaState="playable"
        playbackFailed
        onRetry={onRetry}
      />,
    );
    const el = screen.getByTestId('recording-playback-failed');
    expect(el).toBeInTheDocument();
    // This one IS an error, and is the only one that gets to say so.
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Try again')).toBeInTheDocument();
  });

  it('a request that never returned is its own state, not "no media"', () => {
    render(
      <RecordingMediaNotice
        mediaState="unavailable"
        composeStatus="skipped"
        requestError="HTTP 503"
      />,
    );
    // We could not ask, so we must not answer on the service's behalf.
    expect(screen.getByTestId('recording-media-request-error')).toBeInTheDocument();
    expect(screen.queryByTestId('recording-media-none')).not.toBeInTheDocument();
    expect(screen.getByText(/HTTP 503/)).toBeInTheDocument();
  });

  it('never renders the old undifferentiated message', () => {
    for (const props of [
      { mediaState: 'processing' as const },
      { mediaState: 'unavailable' as const, composeStatus: 'skipped' as const },
      { mediaState: 'unavailable' as const, composeStatus: 'failed' as const },
    ]) {
      const { unmount } = render(<RecordingMediaNotice {...props} />);
      expect(screen.queryByText('Playback error.')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('an empty file is not "nobody was publishing"', () => {
    // composeStatus says ok, and there is still nothing to play: the file
    // exists and holds no video. 306 recordings on disk are exactly this.
    render(<RecordingMediaNotice mediaState="unavailable" composeStatus="ok" />);
    expect(screen.getByTestId('recording-media-empty-file')).toBeInTheDocument();
    expect(screen.queryByTestId('recording-media-none')).not.toBeInTheDocument();
  });

  // A 404/403 is the service ANSWERING. The room-scoped list is authorized by
  // room membership while every id-addressed route under it is authorized by
  // participation, so a room member who missed the call can reach a recording
  // they cannot open — and used to be told the recording service was
  // unreachable, under a Try again button that could only produce the same
  // 404.
  it('a refusal is an answer, not an unreachable service', () => {
    const onRetry = vi.fn();
    render(
      <RecordingMediaNotice
        mediaState="unavailable"
        accessDenied
        requestError="playback-token: HTTP 404"
        onRetry={onRetry}
      />,
    );
    expect(screen.getByTestId('recording-media-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('recording-media-request-error')).not.toBeInTheDocument();
    expect(screen.queryByText(/couldn't reach/i)).not.toBeInTheDocument();
    // No retry: the answer does not change by asking again.
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });

  it('treats degraded as composed, not as a failure', () => {
    // The label came from grading output against wall-clock while the
    // pipeline deliberately drops dead air, so any call where someone left
    // early got marked down. A degraded recording with media plays.
    const { container } = render(<RecordingMediaNotice mediaState="playable" composeStatus="degraded" />);
    expect(container).toBeEmptyDOMElement();
  });
});
