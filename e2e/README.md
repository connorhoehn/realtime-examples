# websocket-gateway e2e

End-to-end Playwright suite. Runs against the **local Tilt cluster** —
no service mocks, only data mocks (fake camera, fake screen share).

## Prereqs

1. `tilt up` in the repo root — frontend, gateway, platform-api, LVS
   all healthy (see `Tiltfile`).
2. Shared DDB + Redis from `agent-hub/services/docker-compose.yml`
   running (Tilt auto-detects).
3. `frontend/.env.local` has `VITE_DEV_BYPASS_AUTH=true` (default).

Expected ports:

| Service       | URL                       |
| ------------- | ------------------------- |
| Frontend      | http://localhost:15174    |
| Gateway       | http://localhost:18080    |
| Platform-API  | http://localhost:13001    |
| LVS           | http://localhost:3901     |

## Setup

```bash
cd e2e
npm install
npx playwright install chromium
```

## Run

```bash
cd e2e
npm test                   # headless
npm run test:headed        # with UI
npm run test:debug         # step through with inspector
npm run test:ui            # Playwright UI mode
npm run lint               # tsc --noEmit
```

Override the base URL when running against a non-default Vite port:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:5174 npm test
```

Run a single shard (calls / hangout / recordings):

```bash
npm test -- tests/calls
npm test -- tests/hangout
npm test -- tests/recordings
npm test -- tests/chat
```

### Pixel-content gate (`videoFrameVerifier`)

The `<video> srcObject + videoWidth` probe proves a track was negotiated;
it does NOT prove the SFU is delivering varied frame content. `verifiers/
videoFrameVerifier.ts` samples a downsampled frame into a canvas, computes
luma variance, and asserts the variance is above a configurable threshold
(default 100). Solid-color "black-screen" failure modes pass the
negotiation probe and fail this gate with an assertion message that names
the failure class.

Usage:

```ts
import { expectVideoIsRendering } from '../../verifiers';

await expectVideoIsRendering(
  page.locator('[data-testid="remote-tile"] video').first(),
  { timeoutMs: 15_000 },
);
```

Used by:
- `tests/calls/two-tab-camera-bidir.spec.ts`
- `tests/calls/three-person.spec.ts`
- `tests/calls/screen-share.spec.ts`
- `tests/hangout/pre-created-hangout-join.spec.ts` (local-tile gate)
- `tests/hangout/multi-user-hangout-join.spec.ts` (remote-tile gate)
- `tests/recordings/record-then-play.spec.ts` (playback gate, 5× per record)

### From Tilt UI

The root `Tiltfile` exposes three manual-trigger resources under the
`e2e` label — click the trigger icon in the Tilt UI:

| Resource    | What it runs                              | ~Time |
| ----------- | ----------------------------------------- | ----- |
| `e2e-smoke` | `tests/smoke.spec.ts` only                | 17s   |
| `e2e-calls` | All call + room scenarios                 | 2-3m  |
| `e2e-all`   | Full suite (calls + rooms + recordings + presence + observability) | 5m+   |

All three depend on the gateway/platform-api/frontend/lvs-sfu resources
being healthy first, so a fresh `tilt up` won't fire them prematurely.
None are `auto_init=True` — manual click only, to avoid running on
every code change.

## Architecture

- **Real cluster** — every test hits the real WS gateway, real
  platform-api, real LVS. No service mocks.
- **Fake camera** — `fixtures/fakeCamera.ts` patches
  `navigator.mediaDevices.getUserMedia` / `getDisplayMedia` with
  canvas + oscillator streams. Each frame draws `USER · timestamp`
  so remote tiles are visually identifiable.
- **Multi-user contexts** — `fixtures/userContext.ts` spawns one
  isolated `BrowserContext` per dev identity. Identity is selected
  via `?as=<first>` (wired in `useAuth.ts` DEV_BYPASS path). Known
  users: `alice` `bob` `carol` `dave` `eve` `frank` `grace` `hank`.

## Layout

```
e2e/
├── playwright.config.ts        chromium-only, fake-media flags
├── fixtures/
│   ├── fakeCamera.ts           canvas → MediaStream installer
│   ├── userContext.ts          createUser / createUserPair / createUserTrio
│   └── index.ts                barrel
├── page-objects/
│   ├── AppShell.ts             sidebar, header, presence
│   ├── Hangout.ts              overlay, tiles, controls
│   ├── RoomsSidebar.ts         room create/join, badges
│   └── index.ts                barrel
└── tests/
    └── *.spec.ts               scenarios (smoke + agent-added)
```

## Adding a scenario test

1. Create `tests/<area>-<scenario>.spec.ts`.
2. Import from `../fixtures` + `../page-objects`.
3. Use `createUser` / `createUserPair` / `createUserTrio`.
4. Drive UI through page objects — DO NOT raw-locate selectors in
   test bodies. If a selector is missing, extend the page object.
5. Always wrap user handles in `try/finally` and call `dispose()`.

Example:

```ts
import { test, expect } from '@playwright/test';
import { createUserPair } from '../fixtures';
import { Hangout } from '../page-objects';

test('hank calls carol — both see remote tile', async ({ browser }) => {
  const { a, b, disposeAll } = await createUserPair(browser);
  try {
    const hankHangout = new Hangout(a.page);
    const carolHangout = new Hangout(b.page);
    await hankHangout.openHangout();
    await carolHangout.acceptIncomingCall();
    await hankHangout.waitForRemoteCount(1);
    await carolHangout.waitForRemoteCount(1);
  } finally {
    await disposeAll();
  }
});
```
