import { describe, expect, it } from 'vitest';
import { recordingIdsFromMessages, toRecordingCardStatus } from '../useRecordingCards';

describe('recordingIdsFromMessages', () => {
  it('collects each recording once, in order, ignoring other cards', () => {
    const ids = recordingIdsFromMessages([
      { metadata: { kind: 'recording', recordingId: 'a' } },
      { metadata: { kind: 'call', callId: 'c' } },
      { metadata: { kind: 'recording', recordingId: 'b' } },
      { metadata: { kind: 'recording', recordingId: 'a' } },
      {},
    ]);
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('toRecordingCardStatus', () => {
  it('names people from the directory and reads the pipeline flags', () => {
    const s = toRecordingCardStatus(
      { recordingId: 'r', stage: 'ready', startedBy: 'mia', participants: [{ userId: 'mia' }, { userId: 'eve', displayName: 'Eve' }], transcriptStatus: 'ready', summaryStatus: 'pending', thumbnailUrl: 'http://x/t.jpg', expiresAt: '2030-01-01T00:00:00Z', durationMs: 5000 },
      (id) => (id === 'mia' ? { displayName: 'Mia Zhao', avatarUrl: 'http://x/m.png' } : undefined),
    );
    expect(s).toMatchObject({ stage: 'ready', recordedBy: 'Mia Zhao', transcriptReady: true, summaryReady: false, thumbnailUrl: 'http://x/t.jpg', durationMs: 5000 });
    expect(s.participants).toEqual([{ id: 'mia', name: 'Mia Zhao', avatarUrl: 'http://x/m.png' }, { id: 'eve', name: 'Eve' }]);
  });
});
