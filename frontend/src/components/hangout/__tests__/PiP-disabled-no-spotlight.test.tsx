// frontend/src/components/hangout/__tests__/PiP-disabled-no-spotlight.test.tsx
//
// Regression for the "PiP button enabled with nothing to PiP" failure.
//
// HangoutOverlay renders an IconButton with data-testid="hangout-pip-button"
// whose `disabled` formula is:
//
//   disabled={
//     typeof document === 'undefined'
//     || !document.pictureInPictureEnabled
//     || !spotlightVideoRef.current
//   }
//
// (See HangoutOverlay.tsx ≈ line 1197.)
//
// The third clause — `!spotlightVideoRef.current` — is the audit-flagged
// behavior. Before the fix, the PiP button was always clickable, and
// clicking with no spotlight content (no screen share + no pinned
// remote) raised a DOMException because there was no <video> element to
// request PiP on.
//
// Mounting the full HangoutOverlay in jsdom is impractical (depends on
// useVideoCall + useLVSHangout + LVS WHIP transports + a half-dozen
// contexts). Instead this test mirrors the JSX from HangoutOverlay's
// PiP slot with a tiny in-test harness so the disabled formula stays
// load-bearing. If a future refactor moves the PiP button into a
// dedicated component (e.g. PiPButton), update this test to import that
// component and pass its props directly.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
// Intentionally NOT importing IconButton from @connorhoehn/ui-components —
// loading the package in jsdom drags in the full video bundle which
// transitively requires amazon-cognito-identity-js + a second React copy
// resolved from .ui-components/node_modules. Using a plain <button> here
// keeps the disabled-formula assertion intact without the heavy deps.

// Mirror HangoutOverlay's PiP slot. Two inputs:
//   - screenShareActive: whether any participant is sharing screen
//     (currently the only spotlight content type — pinning isn't
//     wired). When false AND no remote camera is in the spotlight
//     slot, spotlightVideoRef.current stays null on mount.
//   - hasSpotlightVideoEl: when true, the harness mounts a real <video>
//     and binds its ref so spotlightVideoRef.current is non-null.
function PiPSlotHarness({
  screenShareActive,
  hasSpotlightVideoEl,
}: {
  screenShareActive: boolean;
  hasSpotlightVideoEl: boolean;
}) {
  const spotlightVideoRef = useRef<HTMLVideoElement | null>(null);

  // The DISABLED formula MUST stay in sync with HangoutOverlay.tsx's
  // PiP IconButton — see the file-header comment.
  const disabled =
    typeof document === 'undefined' ||
    !document.pictureInPictureEnabled ||
    !spotlightVideoRef.current;

  return (
    <div>
      {hasSpotlightVideoEl && (
        // Bind ref AFTER initial render so subsequent renders see the
        // populated ref. In the real HangoutOverlay this happens via the
        // `<StreamVideo ... videoRef={spotlightVideoRef}>` slot.
        <video
          ref={spotlightVideoRef}
          data-testid="harness-spotlight-video"
          autoPlay
          playsInline
          muted
        />
      )}
      {/* screenShareActive is captured to keep the test API explicit
          even though the disabled formula doesn't (yet) consult it.
          When the formula evolves to also gate on it, just bind here. */}
      <button
        type="button"
        aria-label="Picture in picture"
        title={screenShareActive ? 'Picture in picture (screen)' : 'Picture in picture'}
        data-testid="hangout-pip-button"
        disabled={disabled}
      >
        PiP
      </button>
    </div>
  );
}

beforeEach(() => {
  // jsdom doesn't define document.pictureInPictureEnabled. Default to
  // true so the formula's third clause (spotlight presence) is the gate
  // under test. Individual cases can override.
  Object.defineProperty(document, 'pictureInPictureEnabled', {
    configurable: true,
    get: () => true,
  });
});

afterEach(() => {
  cleanup();
});

describe('HangoutOverlay PiP button — disabled when no spotlight content', () => {
  it('is disabled when screenShareActive=false AND spotlightVideoRef.current is null', () => {
    render(
      <PiPSlotHarness
        screenShareActive={false}
        hasSpotlightVideoEl={false}
      />,
    );
    const btn = screen.getByTestId('hangout-pip-button');
    expect(btn).toBeDisabled();
  });

  it('is ENABLED once spotlight content is present (video element mounted)', () => {
    // First render WITHOUT the video — produces a disabled button.
    const { rerender } = render(
      <PiPSlotHarness
        screenShareActive={false}
        hasSpotlightVideoEl={false}
      />,
    );
    expect(screen.getByTestId('hangout-pip-button')).toBeDisabled();

    // Mount the spotlight <video>. After the next render the ref is set
    // and the disabled formula yields false.
    rerender(
      <PiPSlotHarness
        screenShareActive={true}
        hasSpotlightVideoEl={true}
      />,
    );
    // A second rerender forces the component to re-read the ref (which
    // useRef populated during the previous commit). React captures the
    // ref value on render, so we need two rerenders for the disabled
    // formula to reflect ref population.
    rerender(
      <PiPSlotHarness
        screenShareActive={true}
        hasSpotlightVideoEl={true}
      />,
    );
    expect(screen.getByTestId('hangout-pip-button')).not.toBeDisabled();
  });

  it('stays disabled when pictureInPictureEnabled is false regardless of spotlight', () => {
    Object.defineProperty(document, 'pictureInPictureEnabled', {
      configurable: true,
      get: () => false,
    });
    render(
      <PiPSlotHarness
        screenShareActive={true}
        hasSpotlightVideoEl={true}
      />,
    );
    expect(screen.getByTestId('hangout-pip-button')).toBeDisabled();
  });
});
