import { defineConfig, devices } from '@playwright/test';

// websocket-gateway end-to-end suite.
//
// Runs against the LOCAL Tilt cluster:
//   - frontend:     http://localhost:15174
//   - gateway:      http://localhost:18080
//   - platform-api: http://localhost:13001
//   - LVS:          http://localhost:3901
//
// No service mocks — only DATA mocks (fake camera, fake screen share) are
// injected via fixtures so multi-user WebRTC tests can run headless without
// physical webcams. Identity is bypassed via the `?as=<user>` URL param
// (wired in useAuth.ts when VITE_DEV_BYPASS_AUTH=true).
//
// chromium-only for now — multi-context WebRTC + fake-media flags are most
// reliable on chromium. Firefox/WebKit projects can be added later when
// the suite matures.

const isCi = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  testMatch: /.*\.spec\.ts$/,
  // WebRTC negotiation + signaling round-trips through the gateway take time;
  // keep generous so flaky-by-design network tests don't false-fail.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: isCi ? 2 : 0,
  reporter: isCi
    ? [['list'], ['html', { open: 'never' }], ['github']]
    : [['list'], ['html', { open: 'never' }]],
  outputDir: './test-results',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174',
    headless: true,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Permissions are granted at context creation in fixtures/userContext.ts
    // (browser-context scope), not here.
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1920, height: 1080 },
        // Use the full chromium binary in `--headless=new` mode rather than
        // the lightweight `chrome-headless-shell` variant. The headless
        // shell crashes with SIGTRAP on some macOS/arm64 builds; the full
        // chromium is more stable and supports all WebRTC + media features
        // the suite needs.
        channel: 'chromium',
        launchOptions: {
          args: [
            // Skip the chromium media permission dialog entirely. Already
            // grants getUserMedia without prompt — combining with
            // --auto-accept-camera-and-microphone-capture triggers a
            // Mach-rendezvous crash on macOS/arm64 (SIGTRAP at launch),
            // so we intentionally omit that flag.
            '--use-fake-ui-for-media-stream',
            // Use the synthetic media source for getUserMedia (chromium
            // returns a green-square video + 440Hz beep). The fakeCamera
            // fixture overrides navigator.mediaDevices anyway, but this
            // flag also covers code paths that bypass the override.
            '--use-fake-device-for-media-stream',
            // Allow autoplay so <video> elements bound to the fake stream
            // start playing without user gesture.
            '--autoplay-policy=no-user-gesture-required',
          ],
        },
      },
    },
  ],
});
