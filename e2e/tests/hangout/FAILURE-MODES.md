# Hangout-join failure modes

Reference catalog for the pre-created-hangout-join + multi-user-hangout-join
specs in this directory. Each entry below names a class of failure the
specs are shaped to surface. Update with the root cause + the commit that
fixed it the first time each fires, so the next person doesn't have to
re-discover the diagnosis.

Format per entry: `Date — short root cause — commit SHA`.

## Announce-race

Gateway advertises a hangout in presence / the room-index broadcast
BEFORE the SFU has the channel registered. First joiner hits 404 on WHIP;
the overlay attaches briefly and then collapses.

How the spec surfaces it: overlay-attach `waitFor` times out, OR overlay
attaches but `expectVideoIsRendering` on the local tile reports
"never produced a sampleable frame".

History: _(empty — fill in when first encountered)_

## ARN / channel-id mismatch

Gateway's notion of channel ID and the SFU's ARN drift (different
prefix, different namespace). WHIP request fires with one ID; SFU
expects another. Connection looks established at the WS layer but no
media flows.

How the spec surfaces it: `expectVideoIsRendering` reports either
"never produced a sampleable frame" (no track delivered) or
"below variance threshold" (placeholder frame delivered).

History: _(empty)_

## Capacity-counter drift

Gateway + SFU disagree on current viewer count for a hangout. Either
over-admits past the cap OR wrongly rejects within-cap joiners.

How the spec surfaces it: multi-user-hangout-join overlay-attach times
out for the second joiner.

History: _(empty)_

## Stale presence after SFU GC

Hangout persists in presence after the SFU garbage-collected the
channel. Row still appears in the sidebar; clicking "Join" hits a ghost
channel.

How the spec surfaces it: row appears within 5s, sidebar.joinRoom
clicks through, overlay attaches, but media never flows —
`expectVideoIsRendering` trips on "never produced a sampleable frame".

History: _(empty)_

## Join-while-empty edge case

First user joining an empty hangout — the SFU must bring up the
router/transport on-demand. If lazy-create is broken, the first joiner's
local-tile renders solid color OR the local <video> never gets a stream.

How the spec surfaces it: pre-created-hangout-join's `expectVideoIsRendering`
on the local tile trips with structured message.

History: _(empty)_

## Cross-repo coordination

When any failure root-cause is SFU-side (not gateway-side), file or
update an LVS hub task rather than working around on the gateway side.
The hub task numbers should be referenced in the History block above.

The gateway-side reliability work for these classes is tracked in
hub#1086 (shard B of #1074, also folds #1076).
