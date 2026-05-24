// e2e/tests/calls/late-localUserId-self-filter.spec.ts
//
// Regression spec for the late-localUserId self-filter bug in
// useIncomingCalls. Asserts that when the page WS lands an invite frame
// BEFORE the identity bootstrap resolves, the invite still reaches the
// queue (the self-filter only applies once localUserId is known).
//
// IMPORTANT: simulating "delayed identity resolution" reliably from
// Playwright is awkward — the FE writes `dev_identity` to sessionStorage
// inside useAuth on first render, BEFORE useWebSocket opens the
// connection, so there's no clean ordering hook to clear it between
// "auth bootstrap" and "WS opens". Attempting to clear sessionStorage on
// a page.goto-injected init script causes the FE to fall back to a
// fresh random identity rather than racing to null.
//
// The same invariant is exercised exhaustively by the UNIT test at
// frontend/src/hooks/__tests__/useIncomingCalls.test.ts which directly
// drives the hook with a synthetic message bus. That's the lock-in
// regression. This e2e file remains as a placeholder so the suite layout
// matches the audit-flagged checklist; flip the .fixme to live coverage
// once a clean delayed-identity helper exists in fixtures/userContext.

import { test } from '@playwright/test';

test.describe('calls/late-localUserId-self-filter', () => {
  test.fixme(
    'invite arriving before identity hydrates still reaches the queue',
    async () => {
      // See the file-level comment. Asserted as a unit test in
      // frontend/src/hooks/__tests__/useIncomingCalls.test.ts. Unfixme
      // once a fixtures-level helper to delay identity resolution lands.
    },
  );
});
