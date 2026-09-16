// usePreJoinCamera — preflight getUserMedia for the green room.
//
// Lifted verbatim from live-video-streaming/ui/src/hooks/usePreJoinCamera.ts
// at LVS Phase 4-G ship (ui-components v2.25.0 / SHA 21996e1). The hook is
// "consumer-provides" per the locked HangoutPreJoinShell contract; it
// will migrate to @connorhoehn/realtime-modules in a follow-up wave, at
// which point this file becomes a one-line import.
//
// Acquires a camera+mic preview stream without publishing it, so the
// user can see themselves before clicking Join. Handles the three
// permission states explicitly so HangoutPreJoinShell can show the right
// fallback:
//   granted  → preview is rolling
//   denied   → "Allow camera access" with browser-help text
//   prompt   → still asking; show a neutral spinner
//
// On unmount, the stream is fully torn down (every track.stop()) so
// the camera LED goes dark when the user navigates away.
//
// The preview stream is intentionally NOT reused as the publishing
// stream — useStudioPublisher's captureAndStart re-acquires fresh
// tracks, which lets the publisher pick different constraints
// (bitrate/encoder hints) and lets the user toggle mic/cam in the
// green room without affecting the eventual publish.

import { useEffect, useRef, useState, useCallback } from 'react';
import { constraintsFor, readDevicePreferences } from './useDevicePreferences';

export type PreJoinPermission = 'pending' | 'granted' | 'denied' | 'blocked' | 'no-device' | 'unavailable';

export interface PreJoinControls {
  stream: MediaStream | null;
  permission: PreJoinPermission;
  errorMessage: string | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  toggleAudio: () => void;
  toggleVideo: () => void;
  retry: () => void;
}

/**
 * `active` opens the green room. `devices` is the microphone and camera the
 * person has chosen: pass it, and picking a different one re-acquires the
 * preview so they SEE the change. Without it the picker writes a preference
 * and the self-view keeps showing the old camera, which reads as a broken
 * control — the whole point of a green room is that what you see is what you
 * are about to send.
 */
export function usePreJoinCamera(
  active: boolean,
  devices?: { microphoneId?: string; cameraId?: string },
): PreJoinControls {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [permission, setPermission] = useState<PreJoinPermission>('pending');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  // Bumped on retry to re-trigger the acquisition effect after a user
  // grants permission in the browser UI.
  const [retryNonce, setRetryNonce] = useState(0);
  const streamRef = useRef<MediaStream | null>(null);
  // Read inside the effect rather than closed over, so the dep array can stay
  // the two ids above instead of the caller's object identity.
  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const acquire = async () => {
      setPermission('pending');
      setErrorMessage(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setPermission('unavailable');
        setErrorMessage('This browser does not support camera/microphone access.');
        return;
      }
      let s: MediaStream;
      try {
        s = await navigator.mediaDevices.getUserMedia(
          constraintsFor(devicesRef.current ?? readDevicePreferences(), { video: true }),
        );
      } catch (err) {
        if (cancelled) return;
        const e = err as DOMException;
        // NotAllowedError = user clicked Block in the prompt; the
        // browser remembers this until they manually allow it (Safari)
        // or until next session (Chrome incognito).
        if (e.name === 'NotAllowedError') {
          setPermission('denied');
          setErrorMessage('Camera and microphone access were blocked. Click the camera icon in your address bar to allow them.');
        } else if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') {
          setPermission('no-device');
          setErrorMessage('No camera or microphone was found on this device.');
        } else if (e.name === 'NotReadableError') {
          setPermission('blocked');
          setErrorMessage('Camera is in use by another application. Close other tabs or apps using the camera.');
        } else {
          setPermission('unavailable');
          setErrorMessage(`Could not access camera: ${e.name || e.message || 'unknown error'}`);
        }
        return;
      }
      if (cancelled) {
        for (const t of s.getTracks()) try { t.stop(); } catch { /* */ }
        return;
      }
      streamRef.current = s;
      setStream(s);
      setPermission('granted');
    };
    void acquire();
    return () => {
      cancelled = true;
      const s = streamRef.current;
      streamRef.current = null;
      if (s) for (const t of s.getTracks()) try { t.stop(); } catch { /* */ }
      setStream(null);
    };
    // Keyed on the chosen ids, not on the object: a caller that rebuilds
    // `{ microphoneId, cameraId }` each render would otherwise tear the camera
    // down and re-acquire it on every keystroke elsewhere on the page.
  }, [active, retryNonce, devices?.microphoneId, devices?.cameraId]);

  // Mute/unmute toggles enable/disable the relevant tracks on the
  // preview stream. Acts as a pre-flight on the user's intent — the
  // publisher hook reads these states when it spawns the real
  // publishing stream so the user joins in the desired mute state.
  const toggleAudio = useCallback(() => {
    setAudioEnabled((prev) => {
      const next = !prev;
      const s = streamRef.current;
      if (s) for (const t of s.getAudioTracks()) t.enabled = next;
      return next;
    });
  }, []);

  const toggleVideo = useCallback(() => {
    setVideoEnabled((prev) => {
      const next = !prev;
      const s = streamRef.current;
      if (s) for (const t of s.getVideoTracks()) t.enabled = next;
      return next;
    });
  }, []);

  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);

  return {
    stream,
    permission,
    errorMessage,
    audioEnabled,
    videoEnabled,
    toggleAudio,
    toggleVideo,
    retry,
  };
}
