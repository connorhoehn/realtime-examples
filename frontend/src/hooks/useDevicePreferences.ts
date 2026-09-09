// frontend/src/hooks/useDevicePreferences.ts
//
// The microphone, camera and speaker this person wants calls to use. Per
// browser, because that is where the devices are: a preference for "the
// headset" means nothing on the laptop without it. `DeviceSettingsPanel`
// (ui-components) edits it; the call surface applies it.

import { useCallback, useState } from 'react';
import type { DevicePreferences } from '@connorhoehn/ui-components/video';

const KEY = 'call-device-preferences';

/** The stored preference, for code that runs outside React (session options). */
export function readDevicePreferences(): DevicePreferences {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as DevicePreferences) : {};
    return typeof v === 'object' && v ? v : {};
  } catch { return {}; }
}

export function useDevicePreferences(): { preferences: DevicePreferences; setPreferences: (next: DevicePreferences) => void } {
  const [preferences, setState] = useState<DevicePreferences>(readDevicePreferences);
  const setPreferences = useCallback((next: DevicePreferences) => {
    setState(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* per-viewer convenience */ }
  }, []);
  return { preferences, setPreferences };
}

/** getUserMedia constraints honouring the preference, falling back to any device. */
export function constraintsFor(p: DevicePreferences, opts: { video: boolean }): MediaStreamConstraints {
  return {
    audio: p.microphoneId ? { deviceId: { ideal: p.microphoneId } } : true,
    // 720p ideal is what the session asked for before this file existed.
    video: opts.video
      ? { width: { ideal: 1280 }, height: { ideal: 720 }, ...(p.cameraId ? { deviceId: { ideal: p.cameraId } } : {}) }
      : false,
  };
}

/** Routes every media element under `root` to the chosen speaker, where the browser allows. */
export async function applySpeaker(root: ParentNode, speakerId: string | undefined): Promise<void> {
  const els = root.querySelectorAll<HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }>('audio, video');
  await Promise.all([...els].map((el) => (el.setSinkId ? el.setSinkId(speakerId ?? '').catch(() => undefined) : Promise.resolve())));
}

export default useDevicePreferences;
