# A10 — no-ghost-tiles: killing one tab ended a three-person call for the other two

Spec: `e2e/tests/hangout/no-ghost-tiles.spec.ts` (hank calls a group DM with
carol and alice, both accept, alice's page is closed with
`runBeforeUnload: false`; hank must see one remote tile and "2 in call").

## Root cause

Nobody told the survivors the call was over. Each survivor's **own frontend**
hung up, because lvs-client turned a harmless subscribe failure into a fatal
session error:

1. Alice's `producer.added` reaches hank and carol ~100–200 ms before the
   kill. lvs-client starts a WHEP subscribe to her, but `WhepSubscriber.start`
   POSTs only after ICE gathering (`waitForIceGather`, 4 s timeout —
   `packages/lvs-client/src/whep.js:153`, `sdp.js:45`).
2. Alice is gone by the time the POST lands: LVS answers **409** ("no
   producers available in channel").
3. `_handleProducerAdded` emitted the rejection as a client `error`
   (`packages/lvs-client/src/client.js`, the catch around `_subscribeTo`).
4. lvs-react puts it in `error`; `HangoutSession` treats any `error` as fatal
   — `phase === 'failed'` → `onEnd()` (`frontend/src/components/hangout/HangoutOverlay.tsx:950-952`)
   → the outer `handleEnd` sends `user-status: left (hung-up)`, a
   self-targeted `ended`, `cancelled`, and `POST /api/video/sessions/<id>/end`.

## Evidence (CDP frames on the two survivors, t = ms after the kill)

```
    21 hank+carol  recv  call.user-status  alice  status:left reason:unload   (alice's pagehide frame)
    21 hank+carol  console  evicted departed peer on gateway signal (alice)
    32 hank+carol  recv  producer.removed  alice audio+video                  (SFU)
    57 hank+carol  recv  call.user-status  alice  status:left reason:peer-disconnected (gateway)
  3917 hank   POST whep?participantId=<alice>      3926 resp 409
  3919 carol  POST whep?participantId=<alice>      3929 resp 409
  3929 hank   phase failed: "WHEP: server returned 409 Conflict" → handleEnd
  3972 hank   sent user-status left hung-up / ended (self) / cancelled; POST .../end
  3984 carol  same
```

- **First frame after the kill:** `call.user-status {status:'left'}` (alice's
  own unload frame, then the gateway's `peer-disconnected`). **No `ended`
  ever arrived** from the gateway.
- **Who sent `/end`:** hank's and carol's own browsers, ~3.9 s after the kill,
  after the 409.
- The gateway is right: realtime-modules 0.99.1 `CallService.handleDisconnect`
  counts the participants left (`remainingAfterDeparture`) and only sends a
  synthetic `ended` when fewer than 2 remain (and then only after
  `rejoinGraceMs`). Three minus one is two, so it sent `user-status: left`.
  Nothing to change in realtime-modules.
- platform-api's session `/end` was only ever called by the survivors
  themselves.

## Fix

live-video-streaming `9841d56` — lvs-client 0.5.1: a subscribe that fails
with 409, or whose target has no live producers left when it fails, is not
emitted as `error`; the leg stays `failed`, so a later `producer.added` for
that peer retries it. Other failures (e.g. a 500) are still errors. Unit tests
in `packages/lvs-client/test/client.test.js` (a 409 after `producer.removed`,
a 409 that beats `producer.removed` plus a retry that opens, and a 500 that
must still surface) — the first two failed before the change.

realtime-modules 0.99.2 (already on main) stopped using Google STUN when the
SFU sends empty iceServers, which cuts the gather from ~3 s to ~140 ms. That
narrows the window but does not close it: any peer who leaves between
`producer.added` and the POST still produced a 409.

## Coordinator note (join/knock lane)

The gateway's leave-after-grace report to platform-api
(`src/realtime-fanout/call/CallService.ts:43`) only covers document calls. This
defect does not go through that path: the call ended because of the
survivors' own hang-up, not a stale platform-api session. So that report is
not extended here. A hard-closed DM participant staying in the platform-api
session until the SFU reaps it is still open, as join-knock.md describes.

## Runs

See the "Runs" section of media-effects-blank.md. The same stack and shas
were used for both.
