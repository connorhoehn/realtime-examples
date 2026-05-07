import { defineConfig, devices } from '@playwright/test';

// Playwright integration test config for tests that require live backends.
//
// Unlike playwright.config.ts (which runs against a standalone frontend),
// this config is for tests that need:
//   - platform-api backend running on http://localhost:3001
//   - ANTHROPIC_API_KEY set in platform-api environment
//   - WebSocket gateway running
//
// Tests in e2e-integration/ assume these prerequisites. Use longer timeouts
// to accommodate real LLM calls and network I/O.

export default defineConfig({
  testDir: './e2e-integration',
  testMatch: /.*\.spec\.ts$/,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'line',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174',
    headless: true,
    ignoreHTTPSErrors: true,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 900 } },
    },
  ],
});
