# A15: hank's row stays LIVE after he leaves during an SFU outage

**Verdict.** The gateway and platform-api were both right. The stale state was in
hank's own browser, and the SFU outage had nothing to do with it. When the
resume dialog's `GET /api/calls/active` came back a moment *after* hank placed
the call, it returned that call. Its `status` check was then answered mid-call
with an `active-call` frame that listed hank himself. That one frame caused both
symptoms:

1. **The LIVE row and the "HA 1" header chip.** `HangoutDomainProvider` folds
   `active-call` into its in-call roster (`inCallUserIds`), so hank landed on his
   own roster. Only a `user-status` frame about hank can take him off again, and
   the gateway never sends those back to the sender. When he hung up, nothing
   removed him. `MessagesPage`'s `liveChannels` adds every roster entry's
   channel, so the DM row kept reading LIVE for good.
2. **"Reconnect to your call?"** `useActiveCallResume` validated the candidate
   as `live`. The `accepted` echo that normally session-dismisses it had already
   arrived about 200 ms earlier, so it cleared nothing. The dialog stayed armed
   but hidden behind the open overlay (`!hangoutOpen`) and appeared the moment
   hank hung up.

The failure rate (1 in 3 to 1 in 6) is the race between the resume fetch, which
fires 800 ms after the page mounts, and the test's `openDm → click call`. That
click comes about 500 ms after the composer appears. A15 is the only leg that
checks the leaver's own row after a hang-up, which is why the bug showed up
there.

## Evidence

### Failing live runs (traces kept in the scratchpad, results-3 and results-6)

This is results-6, hank's context. All times are 2026-09-30 UTC.

| t | what |
|---|---|
| 03:23:33.27 | hank clicks the DM call button (`openDm` finished at 32.79) |
| 03:23:33.50 | carol accepts |
| 03:23:33.562 | `GET :18080/api/calls/active` returns `{"calls":[{"callId":"call-1790738612759-ytemz3","lobbyName":"dm:…carol…:…hank…","callerId":"dev-e2e-hank-xcotui","startedAt":"…33.543Z","durationMs":111,…}]}`, the call started 111 ms earlier |
| 03:23:35.93 | SFU killed |
| 03:23:39.044 | hank `POST …/end` returns `{"remaining":1,"ended":false,"lvsDeferred":true}` |
| 03:23:39.094 | carol `POST …/end` returns `{"remaining":0,"ended":true,"lvsDeferred":true}`, so the platform record is ended |
| 03:23:41.371 | hank `GET …/by-lobby/dm…` returns `{"live":false}` |
| 03:23:53.027 | hank `GET /api/video/sessions/live` returns `{"lobbies":[]}` |

After the Leave, hank made no second `/api/calls/active` read. The dialog he
sees at 03:24:02 was armed by the 33.562 read, 5 seconds before the outage.
Screenshot `results-6/…/test-failed-1.png` shows the LIVE row, the header chip
"HA 1" (hank on his own roster), and the dialog listing carol. results-3 shows
the same pattern: `/api/calls/active` at 02:53:40.435 returned the new call
with `durationMs: 95`.

This rules out the other candidates:

- **platform-api:** the record ended at 39.094, and `by-lobby` and `live` both
  report nothing.
- **Gateway call state:** after the leave no frame or read asked the gateway.
  The deterministic run below also shows the gateway answering correctly.
- **The leave path:** hank's leave went out as `user-status left` + `ended` +
  `cancelled` + `user-status inCall:false`, the same frames as a normal hang-up.

### Deterministic reproduction, with no SFU outage (`e2e/tests/calls/resume-check-mid-call.spec.ts`)

The spec holds hank's `/api/calls/active` read until carol accepts, so the race
always goes the losing way. Frames were captured with CDP (`GatewayFrameRecorder`,
cdp-ws-events), and the full log is in `a15-leave-before-frames.json`. Times are
ms from the first frame:

```
 651 sent call.invite        dm:…carol…:…hank…  callId call-1790740776148-mtx3vj
 764 recv call.accepted      (the echo passes before the resume candidate exists)
 931 sent call.user-status   hank inCall:true
 971 sent call.status        dm:…                      (useActiveCallResume validation)
 977 recv call.active-call   active:true participantUserIds:[hank, carol]   ← hank seeded onto his own roster
1098 sent call.user-status   hank status:left reason:hung-up
1098 sent call.ended / call.cancelled / call.user-status hank inCall:false
1124 recv call.user-status   carol status:left     ← the only roster removal hank ever receives
```

No frame received after 977 names hank. Before the fix, 3 s after Leave, hank's
row still read LIVE, the chip still read "HA 1", and "Reconnect to your call?"
was open (`a15-leave-before-hank.png`). Carol's side was clean
(`a15-leave-before-carol.png`). With the fix, the gateway sends the same frames
(`a15-leave-after-frames.json` has the same `active-call` listing hank). The row
clears and no dialog appears, including over a further 5 s hold.

## The rules (frontend only; no realtime-modules, gateway or platform-api change)

1. **Your own roster entry is removed by your own session leaving.**
   `callRoster.ts` `dropOwnMembership` does this. `HangoutDomainProvider` runs
   it when its session lobby changes away from X (hang-up, end, switch) and
   drops the local user's entry for X. Entries for other lobbies stay, so a call
   the same person is on in another tab keeps its dot. The `active-call` and
   `user-status` folding moved unchanged into `applyRosterFrame` so it can be
   unit-tested.
2. **A resume candidate on the lobby this tab is on is never offered.**
   `useActiveCallResume` gets a new `currentLobbyName` option, which
   `ResumeCallController` passes from the overlay's open lobby. A `live` verdict
   for that lobby is session-suppressed instead of shown. A candidate that was
   surfaced before the tab joined its lobby is session-suppressed when the tab
   joins. Both are session-only, so a refresh mid-call can still offer resume.

The library's behaviour is correct and stays as it is. An `active-call` reply
lists every participant, and `user-status` fans out to everyone except the
sender. The consumer was missing the "I left" half.

## Tests

- `frontend/src/components/hangout/__tests__/callRoster.test.ts`: covers
  seeding, an inactive answer, user-status, the no-op identity, and
  `dropOwnMembership`.
- `frontend/src/providers/__tests__/activeSession.test.tsx`, "call roster: our
  own entry (A15)": seeds self mid-call, closes the overlay, and checks self is
  gone. It fails on the old code. A second case keeps an other-lobby entry.
- `frontend/src/hooks/__tests__/useActiveCallResume.test.ts`, two A15 gates:
  one covers validate-while-on-the-lobby and one covers
  surfaced-then-join-then-leave. Both fail on the old code.
- e2e `calls/resume-check-mid-call.spec.ts` is the deterministic race. It
  doesn't need CI-skip because it never touches the SFU.

## Not this bug: A1 after a gateway redeploy

The coordinator asked about A1 (the callee never gets `call.invite` on the first
run after a gateway pod redeploy). A15 is not the same mechanism. Nothing here
involves gateway or Redis state surviving a restart. The only stale state was
in the leaver's browser memory. I did not see A1's mechanism in these traces.

## Live result

A15 passed 5 of 5 consecutive runs on the live stack with the fixed frontend
(`a15-leave-5x.txt`). Three earlier attempts are not counted, and none of them
failed on the hang-up:

- Two timed out in `restoreSfu`. Tilt's restart of the host SFU took about 90 s,
  past the old 90 s poll, and the hang-up assertions had already passed. The
  spec now polls for up to 180 s, and the test timeout is 360 s.
- One failed in call setup while the gateway pod was redeploying. That matches
  the A1 symptom the coordinator described, and I did not chase it.
