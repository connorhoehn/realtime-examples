# A10 — join-knock: joining someone else's call

Lane: the four ported specs that failed on 01d357df with "no knock", "no call
for the invitee" and "Calling… that never rings" —
`busy-and-consent` (knock / declined knock), `call-outlives-one-participant`
(both: the third person gets in by knocking), `mid-call-invite`, and
`presence-call-feedback` (stale in-call marker).

## What the wire said (CDP, gateway frames + platform-api responses)

Captured with a throwaway Playwright spec that attached a CDP session to each
page (`Network.webSocketFrameSent/Received` on the :18080 socket,
`page.on('response')` for `/api/video|calls`), before and after the fix.

**Knock (busy-and-consent, call-outlives).** Hank and Carol on
`dm:carol:hank`; Bob, on his DM with Carol, presses the header's "Join the
call". Before:

```
bob  HTTP POST 404  /api/video/sessions            ← the only thing Bob sent
```

No `call.status`, no `call.invite` — no knock frame at all. The header
opened Carol's lobby directly; platform-api refuses a stranger on a `dm:`
lobby (lobbyAccess: the people the name lists), so the overlay died and the
header read "In call" over nothing. After:

```
bob   >> call.status        dm:carol:hank
bob   << call.active-call   active:true
bob   >> call.invite        knock-…  targets [hank, carol]  knock:true
carol    (knock-request-toast) → Admit
carol HTTP POST 200 /api/video/sessions/guests
bob   << call.invite        admit-…  admit:true
bob   HTTP POST 200 /api/video/sessions, /:id/join
bob   >> call.user-status   inCall:true   → hank "Bob Martinez joined the call"
```

**Mid-call invite.** Hank's People-control invite reached Bob
(`call.invite` targets [bob]) and Bob's accept reached Hank
(`call.accepted`); then `bob HTTP POST 404 /api/video/sessions` — the same
wall: Bob is not named in `dm:carol:hank`. (Also `POST 403
/api/calls/log/events` for Bob's ring report, same rule.) After: `hank HTTP
POST 200 /api/video/sessions/guests` before the ring; Bob's session POST is
200 and he lands in the call.

**Stale marker (presence-call-feedback).** A ghost socket of Carol's sent
`user-status inCall:true` for `dm:carol:hank` and closed. Hank's header
Join, before:

```
hank HTTP POST 200 /api/video/sessions, /:id/join
hank >> call.user-status  inCall:true          ← no status, no invite
```

The header walked into the dead lobby as a joiner (`isJoiner`, no ring), so
"Calling Carol…" never rang anyone. After:

```
hank >> call.status       dm:carol:hank
hank << call.active-call  active:false          → marker is stale
hank >> call.invite       targets [carol]       → Carol's invite toast
```

## The one design

There was already a correct join path — `HangoutDomainProvider.callUser`
(verify with `status`, then walk in / knock / ring) — and the DM header did
not use it: `MessagesPage.startCall`'s `peerCall` branch called
`openHangout(lobby, …, isJoiner)` directly. And even the correct path ended
at a wall for a third person, because platform-api's lobby rule had no way
to let anyone into a DM's call.

**Rule — joining a call you are not on** (`frontend/src/utils/callAdmission.ts`):

1. Presence says "in a call" → ask the gateway (`status`). Presence is never
   trusted alone: the `inCall:false` is lost when a tab crashes.
2. Not live → the marker was stale: clear it and **ring** the conversation's
   people, as if nobody were on a call. (The behaviour
   `presence-call-feedback` asserts: pill, targeted invite toast, decline.)
3. Live, and you are named in the lobby (or it is an open `room:` /
   `global-hangout`) → **walk in**.
4. Live, someone else's private `dm:` / `dmg:` call → **knock**: `invite`
   with `knock: true` to everyone known on it; any of them admits.

Every Join takes this path: the DM header (`joinCallInProgress`), the
sidebar/Call-picker `callUser` (now a thin caller of it).

**Rule — a third person in a DM's call** (platform-api
`src/lib/lobbyAccess.ts`, "Guests"): a `dm:` lobby admits the people its
name lists, **plus guests of its active session**. Someone allowed on the
lobby records a guest with `POST /api/video/sessions/guests {lobbyName,
userIds}` (404 unless the caller is allowed and the lobby has a call in
progress). The grant lives on the session row, so it dies with the call; a
new call on the same DM has no guests. The frontend grants before it sends:
Admit on a knock (`IncomingCallToast` `admitGuest`) and the People-control
invite (`HangoutOverlay.handleInvite`); a refused grant sends nothing (the
knock stays on screen / "Could not add them to this call"). The call log
accepts a guest's ring/join report like a party's.

Why platform-api and not the gateway: the gateway relays `invite` verbatim
and has no DM membership check for calls (its `authorize` only stops
callerId spoofing); the refusal that stranded the invitee was platform-api's
`assertLobbyAccess` on `POST /api/video/sessions`, and that is where the
policy for "who may hold a media token for this lobby" lives.

## Files

- frontend `src/utils/callAdmission.ts` — `joinInProgressAction`,
  `guestsNeeded`, `grantCallGuests` (+ `__tests__/callAdmission.test.ts`)
- frontend `src/providers/HangoutDomainProvider.tsx` — `knock`,
  `joinCallInProgress` (new on the domain value), `callUser` rebuilt on it;
  `admitGuest` wired to `IncomingCallToast`
- frontend `src/pages/MessagesPage.tsx` `startCall` — header Join goes
  through `joinCallInProgress` with `ringFresh = callUsers(targets)`
  (+ `__tests__/MessagesPage.headerJoin.test.tsx`)
- frontend `src/components/hangout/IncomingCallToast.tsx` — Admit awaits
  `admitGuest` (+ tests in `__tests__/IncomingCallToast.test.tsx`)
- frontend `src/components/hangout/HangoutOverlay.tsx` `handleInvite` —
  grant before ring (+ `HangoutOverlay.call-chat-composer.test.tsx`)
- platform-api `src/lib/lobbyAccess.ts` (guest rule), `src/routes/videoSessions.ts`
  (`POST /sessions/guests`), `src/repositories/*VideoSession*` (`guests`,
  `addGuests`), `src/routes/callLog.ts`, `openapi/video.yaml`; tests in
  `lobbyAccess.test.ts`, `videoSessions.test.ts`, `callLog.test.ts`,
  `MemoryVideoSessionStore.test.ts`

## Spec changes (preconditions, not assertions)

- `busy-and-consent` `establishPrivateCall` also waits for Carol's side to be
  connected. Identities are shared by the tests in a run, so the LVS session
  for `dm:carol:hank` is found again, and a tile left by an earlier test's
  hard-closed tab (a closed Playwright context sends no Leave) satisfied
  Hank's count before Carol joined; Carol then switched away before Hank was
  told she was in, and "Carol Johnson left the call" never showed. This
  surfaced only once the knock tests really put Bob in the call (his ghost is
  the one nobody's rejoin supersedes).
- `presence-call-feedback` checks the rail row's `conversation-live` badge
  rather than `/\blive\b/` on the row text: an earlier call's card preview
  ("… started a call") runs into the badge as "callLive".

## Results (live stack, workers=1, serialized behind A15)

- busy-and-consent (3), call-outlives-one-participant (2), mid-call-invite,
  presence-call-feedback: `--repeat-each=2` → 14/14 passed.
- chat-call-shelf once → 7/7 passed (A1, A3, A4, A6, A11, A15, A16).

## Not fixed here

- **realtime-modules (not edited):** `shouldKnockToJoin('acme:dm:carol:hank',
  'bob')` is `false` (walk in), while docs/recipes/calls.md treats
  `acme:dm:…` as a DM and platform-api refuses the stranger. Rule: a
  tenant-prefixed DM is private like `dm:`. Failing test sketch for
  `src/call/__tests__/lobbyChannel.test.ts`:

  ```ts
  it('a tenant-prefixed DM is private: a non-member knocks, a member walks in', () => {
    expect(shouldKnockToJoin('acme:dm:alice:bob', 'eve')).toBe(true);
    expect(shouldKnockToJoin('acme:dm:alice:bob', 'alice')).toBe(false);
    expect(shouldKnockToJoin('acme:dmg:abc', 'alice')).toBe(true);
  });
  ```
- A hard-closed tab's LVS participant outlives the tab until the SFU reaps
  it; a later call on the same DM finds the session again and shows the
  ghost's tile. Real tab closes send the `/end` beacon; the gateway's
  post-grace platform report (`platformReporter.left`,
  `src/realtime-fanout/call/CallService.ts:43`) covers document calls only
  (`meta.documentId`). Extending it to DM calls is the right fix; out of this lane.
- A guest's call-chat access: the call's chat channel is the DM's
  (`chat:dm:carol:hank`), which a guest is not a member of. The specs do not
  assert it.
