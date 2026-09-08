// Ending a call is not the same as closing the overlay, and only one of them
// releases the broadcast.
//
// `closeHangout` sets `open: false`. That hides the call chrome and leaves the
// session running: the LVS channel keeps publishing and the room stays
// watchable by anyone who presses Watch. The teardown is `endCall()`, and
// until this signal existed the only control bound to it lived INSIDE the
// overlay — so someone who started a broadcast from a room's "Go live" button
// had to go and find the call chrome to stop it, which is the opposite of
// where they were looking.
//
// Verified live on 2026-09-07 that the two really are different: with a
// broadcast running, LVS served real HLS segments and a second person could
// watch; pressing the overlay's hang-up ended it within 4s and the viewer's
// stage said "The broadcast has ended."
//
// These pin the SIGNAL's contract rather than the overlay's internals, because
// the overlay is a 2,500-line component that mounts a WebRTC stack.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('the external end signal', () => {
  const provider = read('../../../providers/HangoutDomainProvider.tsx');
  const overlay = read('../HangoutOverlay.tsx');

  it('is published on the public hangout value, not just the internal one', () => {
    // A page cannot reach HangoutInternalContext; if `endSession` were only
    // there, MessagesPage could still not stop a broadcast.
    expect(provider).toMatch(/endSession: \(\) => void;/);
    expect(provider).toContain('const endSession = useCallback(() => setEndSignal((n) => n + 1), []);');
  });

  it('is a monotonic counter, so the same request can be made twice', () => {
    // A boolean would latch: end, restart, end again, and the second request
    // would be indistinguishable from the first.
    expect(provider).toContain('const [endSignal, setEndSignal] = useState(0);');
    expect(provider).toMatch(/endSignal: number;/);
  });

  it('reaches the overlay, which renders in a sibling component', () => {
    expect(provider).toContain('endSignal={endSignal}');
    expect(provider).toContain('const { hangout, closeHangout, openHangout, endSignal, reportSessionPhase } = internal;');
  });

  it('runs the real teardown, not just a close', () => {
    const effect = overlay.slice(overlay.indexOf('external end requested') - 400, overlay.indexOf('external end requested') + 300);
    expect(effect).toContain('void endCall()');
    // And still closes, so the chrome does not linger over a dead session.
    expect(effect).toContain('onClose()');
  });

  it('ignores the value it mounted with, so a remount does not hang up', () => {
    const effect = overlay.slice(overlay.indexOf('endSignalSeen') - 200, overlay.indexOf('endSignalSeen') + 600);
    expect(effect).toContain('useRef<number | undefined>(endSignal)');
    expect(effect).toMatch(/endSignal === undefined \|\| endSignal === endSignalSeen\.current/);
  });
});
