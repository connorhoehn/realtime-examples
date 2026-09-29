# lvs-sfu restarts during lane B

Tilt's `lvs-sfu` local_resource restarts the host SFU whenever `../live-video-streaming/src` or
`packages/lvs-{client,react}/src` change (its `deps`), so lane B's edits restarted it without a
`tilt trigger`:

| UTC | new pid | cause |
|---|---|---|
| 2026-09-28 23:23:18 | 9275 | RecordingManager / getStats fix (LVS 30361f9) written — released the six leaked `direct-recording` transports of pid 26339 (up since 2026-09-25 08:38) |
| 2026-09-28 23:25:39 | 13401 | `/api/debug/state` consumer `producerId` (LVS 095b4d9) |
| 2026-09-29 00:19:41 | 93298 | lvs-client 0.4.5 / lvs-react 0.6.3 src (LVS f33b1df) — dropped a live call the user had open (see B6/related-sfu-outage-read-as-hangup.md) |

After the coordinator's freeze no further file under those paths was written; the lvs-react 0.6.4 follow-up
(B8) sits on branch `audit/b8-rejoin-not-fatal` (730a8d1), unmerged, because merging it restarts `lvs-sfu`.
Idle state after the lane: `/api/stats` rooms 0, webRtcTransports 0, serverTransports 0.
