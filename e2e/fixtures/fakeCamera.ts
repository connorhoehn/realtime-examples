import type { BrowserContext, Page } from '@playwright/test';

/**
 * Anything with an addInitScript(fn, arg) method — Page and BrowserContext
 * both qualify. Installing on a BrowserContext applies the script to every
 * page (current + future) in that context; installing on a single Page
 * scopes it to that page only.
 */
type AddInitScriptHost = Pick<BrowserContext | Page, 'addInitScript'>;

/**
 * installFakeCamera — replaces navigator.mediaDevices.getUserMedia and
 * getDisplayMedia with canvas+oscillator-derived MediaStreams so multi-user
 * WebRTC tests can run headless without physical hardware.
 *
 * Each captured frame draws "USER · timestamp" so visual inspection of
 * remote tiles (and any screenshot diff) can verify which peer's stream
 * landed on which tile. The audio track is a low-amplitude sine wave so
 * the SFU sees a non-silent track (some VAD logic gates remote video on
 * any audio energy).
 *
 * Must be installed BEFORE the app loads — call via context.addInitScript
 * (which userContext.ts handles). Calling after page.goto() will not
 * shadow the real getUserMedia for code that already captured a reference.
 *
 * The opts.label is baked into the overlay so each user's tile is visually
 * identifiable in the remote grid. Default = 'TEST-USER'.
 */
export interface FakeCameraOptions {
  /** Overlay label drawn on every video frame (e.g. 'HANK'). */
  label?: string;
  /** Canvas video width in px (default 640). */
  width?: number;
  /** Canvas video height in px (default 480). */
  height?: number;
  /** Audio sine-wave frequency in Hz (default 440). */
  audioFrequencyHz?: number;
}

export async function installFakeCamera(
  host: AddInitScriptHost,
  opts: FakeCameraOptions = {}
): Promise<void> {
  const label = opts.label ?? 'TEST-USER';
  const width = opts.width ?? 640;
  const height = opts.height ?? 480;
  const audioHz = opts.audioFrequencyHz ?? 440;

  await host.addInitScript(
    ({ label, width, height, audioHz }) => {
      // Idempotency guard — addInitScript runs on every navigation, but
      // patching getUserMedia twice is a no-op since we capture the
      // already-patched reference on the second run.
      const w = window as unknown as { __fakeCameraInstalled?: boolean };
      if (w.__fakeCameraInstalled) return;
      w.__fakeCameraInstalled = true;

      function makeCameraStream(overlayLabel: string): MediaStream {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d')!;

        // Deterministic hash-derived color per user so each peer's tile
        // has a distinct background — quick visual sanity check that
        // tile A really belongs to user A.
        let hash = 0;
        for (let i = 0; i < overlayLabel.length; i++) {
          hash = (hash * 31 + overlayLabel.charCodeAt(i)) | 0;
        }
        const hue = Math.abs(hash) % 360;

        let frame = 0;
        const draw = () => {
          ctx.fillStyle = `hsl(${hue}, 70%, 35%)`;
          ctx.fillRect(0, 0, width, height);

          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 56px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(overlayLabel.toUpperCase(), width / 2, height / 2 - 20);

          ctx.font = '24px monospace';
          ctx.fillText(
            new Date().toISOString().slice(11, 23),
            width / 2,
            height / 2 + 40
          );

          // Animated dot — proves frames are being produced (a frozen
          // tile typically means the SFU sub stalled).
          const dotX = ((frame * 4) % width);
          ctx.beginPath();
          ctx.arc(dotX, height - 30, 12, 0, Math.PI * 2);
          ctx.fill();

          frame += 1;
        };
        draw();
        // 10 fps — fast enough that the animated dot proves liveness,
        // low enough to keep CPU off the floor when 3+ users render.
        setInterval(draw, 100);

        const stream = (canvas as HTMLCanvasElement & {
          captureStream: (fps?: number) => MediaStream;
        }).captureStream(10);

        // Audio: AudioContext oscillator → MediaStreamDestination.
        try {
          const AC =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          const audioCtx = new AC();
          const osc = audioCtx.createOscillator();
          osc.frequency.value = audioHz;
          const gain = audioCtx.createGain();
          gain.gain.value = 0.05; // quiet — VAD-detectable, not deafening
          const dst = audioCtx.createMediaStreamDestination();
          osc.connect(gain);
          gain.connect(dst);
          osc.start();
          for (const track of dst.stream.getAudioTracks()) {
            stream.addTrack(track);
          }
        } catch (err) {
          // Some environments forbid AudioContext before a user gesture.
          // Tests that need audio should call page.evaluate to resume the
          // context after a click, but most flows only need video.
          console.warn('[fakeCamera] audio track unavailable', err);
        }

        return stream;
      }

      function makeScreenStream(): MediaStream {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d')!;

        let frame = 0;
        const draw = () => {
          ctx.fillStyle = '#0b1220';
          ctx.fillRect(0, 0, 1280, 720);

          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 96px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('SCREEN', 640, 320);

          ctx.font = '32px monospace';
          ctx.fillText(`${label} share`, 640, 400);
          ctx.fillText(
            new Date().toISOString().slice(11, 23),
            640,
            450
          );

          // Sliding bar to prove liveness on shared-screen tiles too.
          const barX = (frame * 8) % 1280;
          ctx.fillStyle = '#3b82f6';
          ctx.fillRect(barX, 690, 80, 20);

          frame += 1;
        };
        draw();
        setInterval(draw, 100);

        return (canvas as HTMLCanvasElement & {
          captureStream: (fps?: number) => MediaStream;
        }).captureStream(10);
      }

      // Stash the most-recent streams on window so tests can grab them
      // for mid-call inspection (mute/unmute, ended state, etc.).
      const stash = window as unknown as {
        __fakeCameraStreams?: MediaStream[];
        __fakeScreenStreams?: MediaStream[];
      };
      stash.__fakeCameraStreams = [];
      stash.__fakeScreenStreams = [];

      const md = navigator.mediaDevices as MediaDevices & {
        getUserMedia: (c?: MediaStreamConstraints) => Promise<MediaStream>;
        getDisplayMedia: (
          c?: DisplayMediaStreamOptions
        ) => Promise<MediaStream>;
      };

      md.getUserMedia = async (constraints?: MediaStreamConstraints) => {
        const stream = makeCameraStream(label);
        // Honor audio:false / video:false by stripping the unwanted track,
        // so audio-only flows (call.audioOnly) don't get a phantom video.
        if (constraints?.video === false) {
          for (const t of stream.getVideoTracks()) stream.removeTrack(t);
        }
        if (constraints?.audio === false) {
          for (const t of stream.getAudioTracks()) stream.removeTrack(t);
        }
        stash.__fakeCameraStreams!.push(stream);
        return stream;
      };

      md.getDisplayMedia = async () => {
        const stream = makeScreenStream();
        stash.__fakeScreenStreams!.push(stream);
        return stream;
      };

      // Surface a fake camera device in enumerateDevices so any UI that
      // gates "Join with video" on a present device passes the check.
      const originalEnumerate = md.enumerateDevices.bind(md);
      md.enumerateDevices = async () => {
        try {
          const real = await originalEnumerate();
          return real.length > 0
            ? real
            : [
                {
                  deviceId: 'fake-camera-0',
                  kind: 'videoinput',
                  label: 'Fake Camera',
                  groupId: 'fake-group',
                  toJSON: () => ({}),
                } as MediaDeviceInfo,
                {
                  deviceId: 'fake-mic-0',
                  kind: 'audioinput',
                  label: 'Fake Microphone',
                  groupId: 'fake-group',
                  toJSON: () => ({}),
                } as MediaDeviceInfo,
              ];
        } catch {
          return [];
        }
      };
    },
    { label, width, height, audioHz }
  );
}

/**
 * Returns handles to the most-recently created camera + screen streams.
 * Useful for muting tracks mid-call, asserting track count, etc.
 *
 * Usage from a test:
 *   const stream = await getLatestFakeCameraStream(page);
 *   // assert tracks
 */
export async function getLatestFakeCameraStream(page: Page): Promise<{
  videoTrackCount: number;
  audioTrackCount: number;
  active: boolean;
} | null> {
  return page.evaluate(() => {
    const w = window as unknown as { __fakeCameraStreams?: MediaStream[] };
    const list = w.__fakeCameraStreams ?? [];
    const s = list[list.length - 1];
    if (!s) return null;
    return {
      videoTrackCount: s.getVideoTracks().length,
      audioTrackCount: s.getAudioTracks().length,
      active: s.active,
    };
  });
}
