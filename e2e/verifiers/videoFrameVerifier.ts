// e2e/verifiers/videoFrameVerifier.ts
//
// Pixel-content assertions for <video> elements. Used by call / hangout /
// recording tests to differentiate "stream connected and rendering real
// frames" from "stream connected but showing solid black / uniform pixels".
//
// The bare srcObject + videoWidth probe in Hangout.getRemoteTiles() proves
// a track was negotiated; it does NOT prove the track is delivering varied
// content. A common SFU failure mode is delivering a track whose every
// frame is a single color (black, magenta, decoder-stall green). Those
// pass the negotiation probe and fail the user. Pixel variance catches it.
//
// Threshold tuning notes:
//   - The fakeCamera fixture renders an HSL background + white text + an
//     animated dot. Empirically that gives luma variance in the low thousands.
//   - The fakeScreen fixture renders a dark navy background + white "SCREEN"
//     text + a sliding blue bar. Variance is similar order of magnitude.
//   - A solid black frame gives variance ≈ 0. A solid-color frame gives
//     variance ≈ 0 regardless of color.
//   - Default threshold (100) leaves several orders of magnitude of margin
//     while still rejecting any true uniform-color failure.

import type { Locator } from '@playwright/test';
import { expect } from '@playwright/test';

export interface FramePixelStats {
  /** Sample dimensions actually used (downsampled from native video). */
  width: number;
  height: number;
  /** Mean luma across sampled pixels (0..255). Sanity check for "solid black". */
  meanLuma: number;
  /** Population variance of per-pixel luma. Solid-color frames trend to 0. */
  varianceLuma: number;
  /** Distinct color buckets observed (4-bits per channel = max 4096). */
  distinctColorBuckets: number;
  /** Largest absolute luma delta from the mean. */
  maxLumaDelta: number;
}

export interface SampleOptions {
  /** Downsample target width (default 64). */
  width?: number;
  /** Downsample target height (default 48). */
  height?: number;
}

/**
 * Default variance gate. Comfortably below the fakeCamera / fakeScreen
 * rendered variance and far above any solid-color frame's variance.
 */
export const DEFAULT_VARIANCE_THRESHOLD = 100;

/**
 * Samples one frame from `locator` (expected to resolve to a <video>),
 * downsamples to ≤ width×height, and returns luma statistics. Returns
 * `null` when the video has no frame yet (videoWidth == 0 or readyState
 * below HAVE_CURRENT_DATA).
 */
export async function sampleVideoFrame(
  locator: Locator,
  opts: SampleOptions = {},
): Promise<FramePixelStats | null> {
  return locator.evaluate(
    (el, { width, height }) => {
      if (!(el instanceof HTMLVideoElement)) return null;
      if (el.videoWidth === 0 || el.videoHeight === 0) return null;
      if (el.readyState < 2) return null;

      const targetW = Math.min(width ?? 64, el.videoWidth);
      const targetH = Math.min(height ?? 48, el.videoHeight);
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      try {
        ctx.drawImage(el, 0, 0, targetW, targetH);
      } catch {
        // Some browsers throw if the video is tainted / has no current frame.
        return null;
      }

      let data: Uint8ClampedArray;
      try {
        data = ctx.getImageData(0, 0, targetW, targetH).data;
      } catch {
        return null;
      }

      const pixelCount = targetW * targetH;
      let sumLuma = 0;
      const lumas = new Float32Array(pixelCount);
      const buckets = new Set<number>();
      for (let i = 0; i < pixelCount; i++) {
        const r = data[i * 4 + 0];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        lumas[i] = luma;
        sumLuma += luma;
        buckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      }
      const meanLuma = sumLuma / pixelCount;

      let varSum = 0;
      let maxDelta = 0;
      for (let i = 0; i < pixelCount; i++) {
        const d = lumas[i] - meanLuma;
        varSum += d * d;
        const ad = d < 0 ? -d : d;
        if (ad > maxDelta) maxDelta = ad;
      }
      const variance = varSum / pixelCount;

      return {
        width: targetW,
        height: targetH,
        meanLuma,
        varianceLuma: variance,
        distinctColorBuckets: buckets.size,
        maxLumaDelta: maxDelta,
      };
    },
    { width: opts.width, height: opts.height },
  );
}

export interface WaitForRenderedFrameOptions extends SampleOptions {
  /** Minimum acceptable luma variance (default DEFAULT_VARIANCE_THRESHOLD). */
  varianceThreshold?: number;
  /** Total time budget before giving up (default 15s). */
  timeoutMs?: number;
  /** Poll interval (default 250ms). */
  pollMs?: number;
}

/**
 * Polls `locator` until sampleVideoFrame() returns a frame whose luma
 * variance meets the threshold. Throws with a structured message when the
 * timeout elapses — the message names *which* sub-condition failed
 * (no-frame vs. low-variance), so call-site agents can route the fix to
 * the right team without re-running with logging.
 */
export async function waitForRenderedFrame(
  locator: Locator,
  opts: WaitForRenderedFrameOptions = {},
): Promise<FramePixelStats> {
  const threshold = opts.varianceThreshold ?? DEFAULT_VARIANCE_THRESHOLD;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const pollMs = opts.pollMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  let lastStats: FramePixelStats | null = null;

  while (Date.now() < deadline) {
    lastStats = await sampleVideoFrame(locator, opts);
    if (lastStats && lastStats.varianceLuma >= threshold) {
      return lastStats;
    }
    await locator.page().waitForTimeout(pollMs);
  }

  if (!lastStats) {
    throw new Error(
      `waitForRenderedFrame: <video> never produced a sampleable frame ` +
        `within ${timeoutMs}ms (no videoWidth or readyState < 2). ` +
        `Likely root cause: SFU did not deliver a track to this consumer.`,
    );
  }
  throw new Error(
    `waitForRenderedFrame: <video> stayed below variance threshold ` +
      `(saw ${lastStats.varianceLuma.toFixed(1)}, need ≥ ${threshold}) ` +
      `after ${timeoutMs}ms. ` +
      `meanLuma=${lastStats.meanLuma.toFixed(1)}, ` +
      `distinctBuckets=${lastStats.distinctColorBuckets}, ` +
      `maxDelta=${lastStats.maxLumaDelta.toFixed(1)}. ` +
      `Likely root cause: SFU delivered a solid-color frame ` +
      `(black, decoder stall, or muted-track placeholder).`,
  );
}

/**
 * expect-style helper. Waits for a non-uniform frame and records the stat
 * snapshot in the assertion message. Soft-fails so multi-tile sweeps can
 * report every failing tile in one run rather than bailing on the first.
 */
export async function expectVideoIsRendering(
  locator: Locator,
  opts: WaitForRenderedFrameOptions = {},
): Promise<FramePixelStats> {
  const threshold = opts.varianceThreshold ?? DEFAULT_VARIANCE_THRESHOLD;
  const stats = await waitForRenderedFrame(locator, opts);
  expect
    .soft(
      stats.varianceLuma,
      `expected luma variance ≥ ${threshold}, saw ${stats.varianceLuma.toFixed(1)} ` +
        `(mean=${stats.meanLuma.toFixed(1)}, buckets=${stats.distinctColorBuckets})`,
    )
    .toBeGreaterThanOrEqual(threshold);
  return stats;
}
