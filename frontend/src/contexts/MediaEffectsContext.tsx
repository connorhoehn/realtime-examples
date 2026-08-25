// MediaEffectsContext — ONE camera-effects engine for the whole app.
//
// Why a context and not per-surface hooks: the effects pipeline
// (@connorhoehn/realtime-modules/client/media-effects) owns a single
// source track and a single output track. The green room previews it,
// the in-call controls mutate it, and the LVS publish path consumes it —
// three surfaces, one engine. Per-surface useMediaEffects() calls would
// each build their own pipeline and the published track would not be the
// previewed one.
//
// Assets are vendored locally (scripts/fetch-media-effects-assets.mjs →
// frontend/public/media-effects/) so the browser never pulls MediaPipe
// WASM/models from a CDN. Color filters work regardless; background
// blur/replace and face sprites need the vendored models.
//
// Selections persist per-browser via persistKey, so a user's chosen
// filter/background survives across calls — the pipeline itself only
// spins up while a camera source is attached AND an effect is active.

import { createContext, useContext, type ReactNode } from 'react';
import {
  useMediaEffects,
  type MediaEffectsController,
} from '@connorhoehn/realtime-modules/client/media-effects';

const MediaEffectsCtx = createContext<MediaEffectsController | null>(null);

/** Local (vendored) MediaPipe assets — see scripts/fetch-media-effects-assets.mjs. */
const LOCAL_ASSETS = {
  wasmBase: '/media-effects/wasm',
  segmenterModelUrl: '/media-effects/models/selfie_segmenter_landscape.tflite',
  faceLandmarkerModelUrl: '/media-effects/models/face_landmarker.task',
};

export function MediaEffectsProvider({ children }: { children: ReactNode }) {
  const controller = useMediaEffects({
    assets: LOCAL_ASSETS,
    persistKey: 'media-effects.v1',
  });
  return (
    <MediaEffectsCtx.Provider value={controller}>
      {children}
    </MediaEffectsCtx.Provider>
  );
}

/** Throws outside the provider — call surfaces require the shared engine. */
export function useMediaEffectsContext(): MediaEffectsController {
  const ctx = useContext(MediaEffectsCtx);
  if (!ctx) {
    throw new Error('useMediaEffectsContext() must be used inside <MediaEffectsProvider>');
  }
  return ctx;
}

/** Optional variant for surfaces that also mount without the provider
 *  (component tests, isolated panels) — they render without effects. */
export function useMediaEffectsContextOptional(): MediaEffectsController | null {
  return useContext(MediaEffectsCtx);
}
