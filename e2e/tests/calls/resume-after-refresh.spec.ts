// e2e/tests/calls/resume-after-refresh.spec.ts
//
// Scenario: Hank + Bob join a DM hangout. Hank refreshes the page mid-
// call. On reload, the ResumeCallDialog must surface within 5s, list
// Bob in the participants row, and a click on Reconnect must reopen
// the HangoutOverlay against the same lobby with Bob's tile visible.
//
// Backend contract under test:
//   - GET /api/calls/active returns the in-flight call for the authed
//     user when ≥1 OTHER live participant is still connected.
//   - The FE useActiveCallResume hook + ResumeCallController surfaces
//     <ResumeCallDialog> when the response is non-empty.
//   - Clicking Reconnect calls openHangout(lobbyName, [], [], false, true)
//     — the same path IncomingCallToast's Join button uses.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { drainIncomingCallToasts } from '../../fixtures/lifecycle-helpers';
import { Hangout } from '../../page-objects';

test.describe('calls/resume-after-refresh', () => {
    test.setTimeout(90_000);

    test('hank refreshes mid-call → ResumeCallDialog appears → Reconnect re-joins', async ({
        browser,
    }) => {
        const pair = await createUserPair(browser, {
            a: { as: 'hank' },
            b: { as: 'bob' },
        });

        try {
            const hankHangout = new Hangout(pair.a.page);
            const bobHangout = new Hangout(pair.b.page);

            // 0. Drain leftover toasts on Bob's page — the gateway
            //    replays active invites (30s window) and the suite
            //    reuses identities, so a foreign invite from an earlier
            //    spec can sit at Bob's FIFO queue head; accepting it
            //    joins a dead call and the resume flow never starts
            //    (observed in full-suite runs).
            const drained = await drainIncomingCallToasts(pair.b.page);
            if (drained > 0) {
                console.log(`[resume-after-refresh] drained ${drained} leftover toast(s) on bob`);
            }

            // 1. Hank opens the hangout overlay.
            await hankHangout.openHangout(pair.b);

            // 2. Bob's incoming-call toast appears + Bob accepts.
            await expect(bobHangout.acceptButton).toBeVisible({ timeout: 5_000 });
            await bobHangout.acceptIncomingCall();

            // 3. Both peers see each other's tiles.
            await hankHangout.waitForRemoteCount(1, 15_000);
            await bobHangout.waitForRemoteCount(1, 15_000);

            // 4. Hank refreshes. The fake-camera init scripts re-install
            //    + the FE re-bootstraps. The server-side CallStateStore
            //    still has Hank's pre-refresh clientId in the call's
            //    participants set until the WS disconnect handler fires —
            //    after the reconnect, Hank's NEW clientId is registered
            //    by replayActiveInvitesForUser AND the resume endpoint
            //    sees Bob's still-live clientId on the other side.
            await pair.a.page.reload();

            // 5. Within 5s of reload (plus the hook's 800ms debounce),
            //    the resume dialog should appear on Hank's page with Bob
            //    in the participants chip list. The dialog testid is
            //    pinned by ui-components ResumeCallDialog.
            const resumeDialog = pair.a.page.locator('[data-testid="resume-call-dialog"]');
            await expect(resumeDialog).toBeVisible({ timeout: 8_000 });

            // 6. Bob shows up in the participants row. We match by either
            //    his display name (when the server-side resume payload
            //    has the SessionMember displayName populated) or his
            //    userId (fallback path — but never raw UUID, and
            //    `dev-bob` is the canonical sub).
            const participants = pair.a.page.locator('[data-testid="resume-call-participant"]');
            await expect(participants).toHaveCount(1, { timeout: 5_000 });
            const bobChipName = await participants.first().getAttribute('data-participant-name');
            expect(
                bobChipName === TEST_USERS.bob.name || bobChipName === TEST_USERS.bob.userId,
                `expected participant chip for Bob, got ${bobChipName}`,
            ).toBe(true);

            // 7. Click Reconnect — HangoutOverlay should re-open against
            //    the same lobbyName.
            await pair.a.page.locator('[data-testid="resume-call-reconnect"]').click();

            // 8. Dialog dismisses (the hook calls dismiss() on reconnect).
            await expect(resumeDialog).not.toBeVisible({ timeout: 5_000 });

            // 9. HangoutOverlay re-opens + Hank sees Bob's remote tile
            //    (the SFU re-uses the same lobby channel for the rejoin).
            await hankHangout.waitForRemoteCount(1, 20_000);
        } finally {
            try { await new Hangout(pair.a.page).hangUp(); } catch { /* ignore */ }
            try { await new Hangout(pair.b.page).hangUp(); } catch { /* ignore */ }
            await pair.disposeAll();
        }
    });
});
