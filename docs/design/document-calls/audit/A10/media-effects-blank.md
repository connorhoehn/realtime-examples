# A10 — media-effects-lifecycle T2/T4: "B&W right after connect leaves the peer blank"

Spec: `e2e/tests/calls/media-effects-lifecycle.spec.ts` T2 and T4. Carol's
remote tile for Hank never decodes a frame (`videoWidth` 0, the tile falls
back to its avatar) after Hank applies B&W.

## Root cause — not the effects pipeline

The SFU gave Carol a **dead producer** for Hank, left over from the previous
test in the same worker.

- e2e identities are per worker (`fixtures/runIdentity.ts`:
  `dev-e2e-<persona>-<RUN_NONCE>`). Consecutive tests in a file therefore
  reuse the same hank and carol, the same `dm:` lobby, and the same LVS
  channel, and so the same memberId (uuidv5 of `arn#userId`).
- The previous test ends with `disposeAll()`, which closes the browser
  contexts without a WHIP `DELETE` and without a DTLS close. Its publisher
  transports stay on the SFU (`ice=disconnected dtls=connected`) until ICE
  consent expires, 30–45 s later.
- The next call publishes again under the same participantId, so the
  participant now carries two video producers, and the dead one comes first.
  WHEP's `findProducerOfKind` (live-video-streaming
  `src/api/channels/whep.js:243`) returns the participant's first live
  producer of a kind. Every subscriber made in that window consumed the dead
  producer.

`/api/debug/state` at the moment of the failure (one room, both people
published twice):

```
P 2e0303e9 (hank, old transport ice=disconnected)  scores h:0 f:0   pk 114
P 4c98bc9e (hank, new transport ice=completed)     scores h:10 f:10 pk 397
P 5f4bba57 (carol, old)                            scores h:0 f:0
P b85abf77 (carol, new)                            scores h:10 f:10
C of <hank's old producer>  cur=null pref={spatialLayer:1} producerScores [0,0]
```

Hank's side was healthy the whole time, from instrumented runs using the
engine and lvs-react hooks in window arrays:

- The engine built its pipeline and drew at rAF rate (`video.readyState` 4
  from the second frame).
- `replaceLocalVideoTrack` swapped the canvas track in: `replaceCameraTrack`
  returned true, and the sender track was live.
- The outbound simulcast layers were encoding, at 320×240 and 640×480.

It was also always both directions: Hank's own tile for Carol was blank too.
The effect only decides when the spec starts looking.

Why only some orderings fail:

- It needs a previous test in the same worker that ended within the consent
  window, on the same identities.
- T4 fails 3/3 after T2. T2 passed after T4 in the same run: T4 ends on a
  second call whose dead producer had been reaped by the time T2's call
  started.
- The baseline's T2 failed after T1, the first test in the file.
- `media-effects.spec.ts` passes because it runs its own two-person call
  first.

The brief's canvas hypothesis doesn't apply. The pipeline draws before the
first frame is captured: the engine's rAF loop starts with the pipeline, and
the hidden `<video>` reaches readyState 4 within ~10 ms. It isn't a replaced
producer with a paused or ended track either. It is a second producer for
the same member.

## Fix — SFU, one member one publisher

live-video-streaming `043bf99`: after a WHIP registers its producers,
`supersedeStalePublishers` (`src/api/channels/supersedePublisher.js`, called
at `src/api/channels/index.js:655`) closes the same participant's other
producer transports on that channel.

- `producer.removed` fans out, and lvs-client's republish-race path
  re-subscribes subscribers to the live producer.
- A `:screen` share is its own participantId, so a camera publish never
  touches it.
- The call runs after the new producers are registered, so the participant
  never drops to zero producers and leaves the room.

This matches the gateway's "one person, one seat" rule in realtime-modules
0.99.1. It also covers the product case of a refresh or rejoin inside the
consent window. join-knock.md found the same "hard-closed tab from an earlier
test on the same dm: session" pattern in busy-and-consent.

Unit test: `test/whip-supersede-publisher.test.js`, registered in
`test/run-unit-tests.js`. The unit suite shows 222 passed; the 2 failures
(`createRetry`, `anti-stampede-multi-pod`) fail the same way on main.

## Runs (live stack)

Before the fix, on a frontend from this worktree with the stock SFU:

- T2|T4 `--repeat-each=3`: T4 failed 3/3, T2 passed 3/3. That was run twice.
- T4 alone, or T4 after T4, passed. T4 after any other test failed.

After `043bf99` was deployed to the SFU (Tilt restart), the same run passed
6/6.

Final runs on the main stack are listed at the end of this file.

## Final runs — main stack, 2026-09-30

Stack: realtime-examples `02219dda` (realtime-modules 0.99.3, the gateway on
the rebuilt pod), with the frontend-dev dep bundle rebuilt on lvs-client
0.5.1, and live-video-streaming `043bf99` on the SFU.

| Spec | Result |
| --- | --- |
| `hangout/no-ghost-tiles` | 3/3, twice (once during the gateway rollout, once on the settled pod) |
| `calls/media-effects-lifecycle`, whole file | 18/18 (`--repeat-each=3`, so T2 and T4 each ran three times after another test) |
| `calls/chat-call-shelf` | 7/7 |
| Regression check for the supersede: `chat-call-shelf-sfu`, `ghost-session-eviction`, `refresh-mid-call`, `resume-after-refresh`, `screen-share` | 11/11 |

The media-effects cause does not depend on ICE timing, so 0.99.2's gather
change leaves it as it was. It needs a stale producer for the same member,
and that lives for the whole ICE-consent window.
