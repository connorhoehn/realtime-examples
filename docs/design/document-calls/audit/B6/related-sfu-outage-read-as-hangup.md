# Related observation (recorded for the coordinator, not fixed in lane B)

2026-09-29 00:19 UTC: the lvs-sfu host process restarted (Tilt restarts `lvs-sfu` when
`../live-video-streaming/packages/lvs-{client,react}/src` change — lane B's lvs-client 0.4.5 edit
triggered it). A live call in the user's own browser on the same stack saw its LVS socket refused
(`ERR_CONNECTION_REFUSED` on :3901; platform-api `/end` answered 503).

Wrong diagnosis: when the SFU socket refuses mid-call, the overlay logs
"last peer hung up — call over" and ends the call, instead of showing the shelf's reconnecting /
error state with Rejoin. An SFU outage is read as the last peer hanging up. B6 (forced ICE failure,
LVS still up) recovers correctly in the shelf; this is the SFU-down variant, which it does not cover.

## Frozen remote tile reported 00:19–00:21 UTC — is lvs-client 0.4.5 the cause?

Timeline of lane B's own disruptions in that window: the lvs-client / lvs-react `src` edits (f33b1df)
restarted `lvs-sfu` at 00:19:41 UTC (Tilt dep), and lane B ran `tilt trigger frontend-dev` at ~00:21
UTC to reload the linked packages (the Vite restart reloads every open page). Either would drop or
re-establish a live call mid-flight.

The client change itself only touches the failure path (a WHEP leg ending `failed` with 401/403). Checked
against the served build (0.4.5 / 0.6.3 on disk, the served lvs-react bundle contains the new code):
`bidir-regression-lvs-client-0.4.5.json` — a fresh 2-person DM call on the shelf:
- variance-positive remote video both ways (luma var 254 and 602);
- 20 s of 2 s samples: both SFU video consumers' byte counters advance every step (5 187 → 261 608 and
  4 401 → 187 127 bytes), both pages' inbound `framesDecoded` advance every step (4 → 206, 5 → 207),
  0 stalled steps;
- 5 rapid camera toggles: Hank's tile on Carol goes to initials in 131–143 ms and back to live video in
  488–492 ms with frames decoding, exactly one Hank tile throughout.
`two-tab-camera-bidir` and `camera-toggle-no-flicker` themselves cannot reach a call (the A10 baseline
"Start hangout" entry-gone failure, re-confirmed); the probe above runs their assertions through the DM
shelf entry. Verdict: no regression from the client change; kept.
