---
name: deck-preview
description: Turn mock project or transcript data (the seeded Release plan document, a planning-call recording) into a representative slide deck, preview it without writing anything, and optionally save it as an editable presentation document with a real .pptx. Use when asked for "a quick deck/visual from this meeting or project", to check the deck path, or to seed a presentation for a demo.
---

# Deck preview: material → preview → presentation document

## Fast path — one command (loop 25)

```sh
node scripts/deck-preview.mjs                                    # today's Release plan → draft → preview (writes nothing)
node scripts/deck-preview.mjs --from recording                   # today's planning call instead
node scripts/deck-preview.mjs --from doc --save audit-<name>     # …and save it as an editable presentation (v1)
node scripts/deck-preview.mjs --from doc --save audit-<name> --channel general   # …shared with #general's members (e.g. ?as=connor) WITHOUT posting there (meta.announce:false); add --post only if a person asked for the card in chat — loops never post
node scripts/deck-preview.mjs --deck <documentId> --revise "Remove one bullet" --slide <slideId>   # a deck-revise run, followed to the end
node scripts/deck-preview.mjs --deck <documentId> --check     # check a SAVED deck's head (hand edits, revise runs) against what it cites; ~1 s, no model
```

It builds the dev token, derives today's seeded ids, calls fixture → preview, writes every slide's SVG plus an
`index.html` contact sheet to `--out` (default a temp dir; open it with Read to look), and prints one JSON object:
`source`/`reason`, title, `slideCount`, slide titles, warnings, `material`, `contactSheet`, per-call ms. `--save`
creates the row **through the gateway** (WebSocket `crdt createDocument`, the call the New document dialog makes)
as the owner, then saves v1 — so the deck is in the Documents list, opens in the editor and accepts `revise-run`.
`--revise` sends a fresh `requestId` with `baseRevisionId` = the head and prints the `write` step's output
(`revisionId`, `facts`, `summary`) or the refusal. Measured 2026-09-23: preview **5.3 s / 1 call** (fixture 5.0 s —
the model — preview 7 ms); `--save` adds 0.1–0.4 s; `--revise` 6–10 s. Before the script the same path took
8–10 tool calls and a Playwright session for the save. Re-measured 2026-09-24 on a fresh 8-segment transcript
(`--from recording --id <any ready recording>`): 9.9 s (fixture 9.9 s, preview 12 ms), `source: model`, 7 slides
grounded in the transcript. Identity is `--as frank` (default; `dev-frank`, byline
"Frank Davis"). The fixture route is rate-limited to 6/min per user. Concurrent identical asks (same material,
title, person) share ONE model call across replicas and get the same draft (platform `9cc9bc4`, NFR #162; the
answer is kept 15 s, so asking again right away returns the same draft — wait, or change `--title`, for a new one).
Without `--title` the deck title is the source's title ("Call with Frank Davis & Connor Hoehn"), not the model's
slide-1 title. If the fixture answers 400, seed:
`node scripts/seed-active-now-scenario.mjs --no-chat` (the default seed also posts DM lines as seeded people).

Re-measured 2026-09-24 (Loop 31) on the per-revision `presentation-revisions` storage (NFR #188): preview 10.0 s
(the model), `--save` 0.18 s, `--revise` 6.4–6.5 s; nothing in the helper changed. In the app every view reads a
deck's revisions through realtime-modules `usePresentationRevisions` (0.95.3): one cache per deck, and a revision
written while a view is open is prepended with one `GET …/revisions/vN` (a reader saw it +1.1 s after the run
ended). An instruction that says "the title slide subtitle" now checks the subtitle, not the deck title.

**Check the draft against its source (Loop 33).** `--check` asks the fixture for the text the model read
(`includeMaterial: true` → `materialText`, platform `f4048a9`), writes it to `<out>/material.txt` beside
`spec.json`, and prints `check.flagged` / `check.items`: every slide phrase (title, eyebrow, bullets, columns,
quote, chart, notes, deck subtitle) with a **number**, **date word**, **name** (a capitalised word the source
and the word list lack, or two capitalised words in a row with one missing) or **status word** (confirmed,
verified, reviewed, assigned, defined, done …) that the material does not contain — plus `check.sources`
(a slide citing nothing or an id that is not the material's). Exit code 2 when anything is flagged.
`--deck <id> --check` (Loop 34) checks a saved deck's head revision the same way: its stored `sources` are read
with `POST /api/deck/fixture {materialOnly:true}` (platform `1595654`; the text only, no draft) — 0.9 s instead
of a 6–14 s model call; add it to `--revise` to check what the run wrote. `--recheck <dir>` re-runs it on a saved `--out` dir with no network.
`--deck <id> --check --slides N` (Loop 38) also reports `slides` (content slides; the Sources slide is extra)
and `measured` against the asked N — a miss exits 2. A status flag carries `sourceSays` (the source's own
verb it replaced); the status list is kept in step with platform `draftRequest.ts` STATUS_WORD. It is deterministic and cheap; treat a
flag as "read that slide", not as proof — a paraphrase can trip it ("Rollback owner assigned" for "I will take
the rollback") and an invented claim in ordinary words can pass it.
Eval 2026-09-24 (one model call each; before → after the prompt fixes in `f4048a9`):
Release plan **3 flagged → 0** ("tracked" drafted as "reviewed / confirmed / verified"; 7 spec slides incl. 3
empty dividers → 4), planning call **2 → 0** ("needs an owner" drafted as "Owner assigned", "Mitigation plan
defined"; now Decisions / Actions / Open items), project brief `audit-l33-offline-sync-brief`
(`00df6154…`, owners, dates, numbers) **offline fallback → model, 0 flagged** (the model's blank column entry
had thrown the draft away). 6.5–14 s per preview, the model is all of it. A page is read as plain text
(`# heading`, `- item`) — before, the edit format's `#1 paragraph:` markers leaked into a deck title.

Everything below is the route-level detail the script wraps — read it when a step fails or you need a route
the script does not call.

## Routes

The whole path already exists on platform-api (`:13001`). Do not hand-build
slides, SVGs or `.pptx` files; call these routes in order and stop at the
step you need. Routes: `platform-api/src/routes/deck.ts`,
`platform-api/src/routes/documentRevisions.ts`.

| Step | Call | Writes? |
|---|---|---|
| 1. Draft | `POST /api/deck/fixture {from:{recordingId?,documentId?,personId?},title?}` → `{spec, source, reason?, warnings, material}` | no |
| 2. Preview | `POST /api/deck/preview {spec}` → `{title, slideCount, slides:[{id,title,svg}], warnings}` | no |
| 3. Save | `POST /api/documents/<id>/revisions {spec, label?, transcriptIds?}` → 201 `{revision:{id:'vN', slideCount, sizeBytes, slides}}` | yes |
| 3b. Edit a saved deck | `POST /api/deck/revise-run {documentId, instruction, requestId, slideId?, target?, sources?, baseRevisionId?}` → 202 `{runId, channels}`; follow the run; read the revision it wrote (below) | yes — the run writes |
| 4. Read back | `GET …/revisions?limit=N[&before=vK]` (a page, newest first, summaries — only the head carries `slides`; `total`, `nextCursor`; Loop 30) or the unpaged `GET …/revisions` (every revision, oldest first, with slide lists — grows with the history, avoid on long decks), `…/revisions/vN` (one revision + its slide list), `…/revisions/vN/spec`, `…/revisions/vN/file` (.pptx), `…/revisions/vN/slides` (every slide's SVG in one response, NFR #6; the per-slide `…/slides/<slideId>.svg` still exists). All need `document:read` (#135) | no |

Storage (platform `ebb24ef`, `2564f12`): only the head revision keeps its spec and slide list on the
row; older ones are `specRef` / `slidesRef` blobs (`deck-spec-*.json`, `deck-slides-*.json`) that the
read routes resolve — `GET …/revisions` returns every revision's `slides` as before. A save the row
guard refuses (row over **300 KB**, was 380 — logged as an error; a warning past 200 KB) answers 413; the
legacy `revisionSlides` map is gone from every row it could be proven redundant on
(`platform-api/scripts/backfill-revision-slides.ts`, dry run by default, Loop 26); a `.pptx` over the durable copy's 350 KB (≈ 40 slides with long notes)
currently fails 500 — keep audit decks ≤ 32 slides.

## Counting slides (one rule, everywhere)

The renderer appends a **Sources** slide (id `sources`) after the spec's own, built from every
citation. It is a real slide of the deck: `slideCount` on a revision, the preview's `slides`,
the `.pptx`'s slide XMLs, the run card's "of N", the Active Now pane's "vN · N slides" and the
editor's pager/filmstrip (ui-components ≥ 2.384.1: a locked "Generated" thumb after the deck's
own, numbered on) all count it. So `spec.slides.length === slideCount - 1`; a deck drafted with
4 slides is a 5-slide deck. Never "fix" a count that looks one too high, and never write a spec
slide with id `sources`. The editor's slide-cap meter (`n / 40`) is the exception: it counts
what can be authored.

## Auth (local dev)

The platform runs with `SKIP_AUTH=true` and reads `sub` from an unsigned JWT, sent as `Authorization: Bearer $T`
on every call (a request with no bearer is 401 even under SKIP_AUTH):

```sh
b64(){ printf '%s' "$1" | base64 | tr -d '=\n' | tr '+/' '-_'; }
T="$(b64 '{"alg":"none","typ":"JWT"}').$(b64 '{"sub":"dev-frank","email":"frank.davis@local.dev","given_name":"Frank","family_name":"Davis","custom:orgId":"dev-org"}').x"
```

The gateway WebSocket (`ws://localhost:18080`) reads the same token from the **subprotocol**
(`new WebSocket(url, ['bearer-token-v1', T])`), as the app does. `?token=` is not read there: the socket gets a
random `dev-user-xxxxxx`, and a document it creates belongs to nobody you can sign in as (loop 25 left one such
`audit-l25-release-plan`, `72a800aa…`). Revision reads need `document:read` (owner, editor, named viewer or a
member of the row's channel; platform `c934af6`, NFR #135): read as the identity that saved, or you get 404.

## Mock material

Seed it with `node scripts/seed-active-now-scenario.mjs` (idempotent). Ids use
the local day, e.g. for 2026-09-22:

- recording: `active-now-2026-09-22-planning-recording` (Connor + Frank call;
  `GET /api/recordings?limit=50` as `dev-frank` lists it) — pass it as `from.recordingId`; the draft cites the
  transcript `…-planning-transcript` and names it in `transcriptIds` (send those on the save)
- project doc: `active-now-2026-09-22-release-plan` ("Release plan"). platform-api has no
  `GET /api/documents/<id>` (404 for every id) — the fixture's `material.document.characters` is the check that it read it.

## Honest labelling (check it, never strip it)

- `source: 'model'` means Claude wrote the draft (a `subtitle` the model puts on the title slide is lifted to the
  deck, platform `558faae`; any other stray field still falls back). `source: 'fixture'` means it
  was folded offline; the deck title starts `[deck-fixture]`, the cover
  eyebrow says "Built offline from local material", and `reason` says why.
  `reason` mentioning stale credentials → `tilt trigger claude-creds-extract`
  (Tilt on `--port=11350`), then retry.
- Every slide cites its source; `warnings` lists uncited material. A
  transcript is cited by its participants ("Call with Connor Hoehn & Frank
  Davis"), never the wire lobby id.

## Editing a saved deck — the pipeline route (optimized agentic path)

Every edit that changes a document is a real `deck-revise` pipeline run, and the
run — not the caller — writes the revision (contract: `docs/design/documents-editor-handoff/REVIEW.md`
"Composer edits run as pipelines"). An agent never applies a model answer and saves it itself.

1. **Start:** `POST /api/deck/revise-run {documentId, instruction, requestId, slideId?, target?, sources?, baseRevisionId?}`
   → 202 `{runId, pipelineId:'deck-revise', requestId, replay, channels}`. Always send a fresh `requestId`
   (idempotency key, 24 h, per user+document): a retried POST with the same one answers the same `runId`
   with `replay:true` and starts nothing. Send `baseRevisionId` = the head you read.
2. **Follow:** poll `GET /api/pipelines/deck-revise/runs/<runId>` until `status` is `completed` or `failed`
   — or `paused_at_breakpoint` / `awaiting_approval` when you passed `breakpoints:[stepId]` (the run then waits for
   `POST /api/pipelines/deck-revise/runs/<runId>/breakpoint/<stepId>/resolve {action:'continue'}` → 204; stop it with
   `POST /api/pipelines/<runId>/cancel`; both reach the replica that holds the run; meanwhile the Active Now card and pane say why it waits — "Paused at <stepId>" for a breakpoint, "Needs approval" for an approval gate (the run row's `pause`, realtime-modules ≥ 0.92.0 `detail.pause`) — and "Running" again once resolved)
   (steps `load → propose → check → write`), or listen on `pipeline:run:deck-revise:<documentId>` for
   `pipeline.deck.revise.completed|failed` (ids only; the outcome is also durable on MQ, the phases are Redis-relay only). Any revision written to the document (a `/deck` run, a revise, a save, an Undo) also sends `pipeline.deck.revise.revision-written {documentId, revisionId, slideCount}` on that channel (Redis + MQ); an open presentation page re-reads its list on it, so there is no need to reload a window to see the new version (NFR #15).
3. **Read what it wrote:** the `write` step output `{written, revisionId, baseRevisionId, changedSlideIds, summary, warnings, facts?, changes?, retried?, rebasedOnto?}`; `changes` names what moved when nothing was countable (`["slide 1 subtitle"]`, summary `… Changed: slide 1 subtitle.`, Loop 29 ppt) — `facts` empty + `changes` empty means the edit changed nothing;
   `written:false` / `revisionId:null` means the answer changed nothing and nothing was saved. **The summary is
   verified, not the model's word** (platform `056153d`): the `check` step parses the countable parts of the
   instruction with a deterministic parser — "one word shorter", "10 words or fewer", "under 40 characters",
   "fewer bullets", "three bullets", "add / remove a bullet", "keep the title", "remove the notes", scoped to
   the field, the slide or the deck — and to the part the instruction NAMES: "shorten the title of slide 2"
   (also "slide 2's title", "the title on the second slide") measures slide 2's title even in a deck-wide run
   (`Measured: Title: 5 → 3 words`, run `b217a327`, platform `a6779bd`/`0ef3714`/`59f12c0`, NFR #145); a
   slide-scoped run keeps its own slide; an instruction naming no part measures as before — measures the proposal before and after, gives the model ONE more try
   told the numbers (`retried:true`), and records `facts` ("Title: 3 → 2 words"). The summary is the model's
   claim with any sentence the numbers contradict dropped, then `Measured: Title: 3 → 2 words.` — a claim
   about length that the check did not measure never stands (the summary's own claim is measured too). Read
   `facts`, not the prose, when you report what changed. Then
   `GET /api/documents/<id>/revisions` → the new head, and step 4 below for its slides / .pptx.
   A composer edit's `.pptx` is NOT rendered at write (NFR #178): the first `GET …/revisions/vN/file` builds it
   (content key `deck-pptx-<sha256>.pptx`, one build across replicas; answer header `x-pptx-source`:
   built / joined-local / joined-remote / memory / blob / mirror). Expect ~0.1–0.9 s on that first download, ~5–10 ms after.
   A model login failure fails the run with code `model-auth` (category `ModelAuth`, not retryable): refresh
   the credentials (`tilt trigger claude-creds-extract`), then start a new run.
4. **Failures:** `load` fails with `revision-conflict` when the base is stale (deck-scoped edits never rebase;
   slide/field-scoped ones rebase up to 3 times if the edited slide is unchanged) — re-read the head and ask
   again. `propose` fails `model-failed` / 502 / 503 with the reason (stale credentials →
   `tilt trigger claude-creds-extract --port=11350`). `check` fails **`constraint-not-met` / 422** when the
   second answer still misses what was counted, with the measurements in the error ("Title has 3 words; before
   it had 3. Make it 2. Measured: Title: 3 → 3 words. Nothing was saved.") — an impossible ask ("make the title
   0 words") ends here honestly (live 2026-09-23: run `1e84ef96`, head stayed v7). Nothing is written on any failure.
   Two runs racing on one deck (loop 25, 2 platform replicas): a deck-scoped loser fails `revision-conflict`; a
   slide-scoped edit of a DIFFERENT slide rebases onto the winner (`rebasedOnto`) since platform loop-25's
   key-order fix — before it, every scoped rebase was refused as "changed the same part".
   Only the deck's owner or an editor may start a run (platform `0ad794d`, NFR #41): anyone else gets
   **403** and nothing starts — seed decks as the identity that will edit them.
5. **See it:** `/pipelines/deck-revise/runs/<runId>` — the `check` row carries the measurement card
   (`deck-check-output-card-check`: one chip per fact, "Asked the model again", the phrases it counted, the
   summary; failed → "Edit not saved" and the error verbatim) and the `write` row the revision card
   (`data-testid="deck-revision-output-card-write"`: "vN written", "from vBase", "n slides changed of N",
   the summary, the fact chips (`-fact`, `-retried`), the changed slides only, Download .pptx, Open presentation). A run whose edit changes
   nothing writes no revision: the card reads "Nothing changed from vBase" with the summary and a
   warning ("The agent returned the deck unchanged."), and the editor's status line says the same.
6. **Undo (what the editor does):** a revision a run wrote names it in the list
   (`GET …/revisions` → `producedBy: {pipelineId:'deck-revise', runId, requestId}`). To take it back, read
   the revision before it (`GET …/revisions/<prev>/spec`) and `POST …/revisions {spec, baseRevisionId:<agent's id>}`
   — a new revision, conditioned on the agent's one, so a second undo or a newer save gets 409. The editor
   derives this from the list, so its Undo survives a reload or pod swap.
7. **In the editor (ui-components ≥ 2.373.0):** the dock has no banners. The latest notice, error or
   the Undo offer is ONE status line inside the composer (`presentation-composer-notice` /
   `-error` / `-undo-offer`, Undo is `presentation-composer-undo`); the scope switch sits on the
   composer's mode row; the suggestion chips appear only while the input is empty and focused, above
   the input. Clicking a chip STARTS A RUN — an audit that only wants to focus the input must not
   click where the chips appear.
   While the input is empty and unfocused, with no status to show, the composer is ONE row
   (`data-collapsed="true"`: mode pill, the slide reference chip (≥ 2.373.2 — before that it was
   hidden while idle), input, Run agent); the toolbar, mode row, scope switch and Deck actions come
   back when the caret enters the input. So an Undo offer keeps
   the full composer up; dismissing it (×) is local and collapses it. A real click in the idle input
   expands it (the chips appear above, the toolbar below, under the pointer — nothing fires, the
   click's target is the composer). In a hidden automation tab rAF/ResizeObserver do not run: dispatch
   a `resize` before measuring or the explorer frame keeps a stale height.
   Field-scoped edits go through **Deck actions → Revise one part → Title / Bullet n / notes** (the menu works from
   ui-components 2.373.4; before, opening it collapsed the composer). If the gateway restarts mid-run the phase frames
   are lost: the editor reads the run after 15 s of silence and settles it (host `e349d162`), so a strip stuck on
   "Checking the edit" for longer than that is a real problem, not a lost frame.
8. **Links:** `/documents/<id>?revision=vN&anchor=<slideId>` opens that revision on that slide for the owner's editor
   too (host `10d593d4`; Active Now's "Open presentation" uses it). The owner gets the editor only when the deck is in
   the gateway's document list — if an owner sees the read-only view, check the list (NFR #79).
   "Open run" on the task strip keeps the tab's `?as=` (host `5db24c85`); the run page says "by <display name>"
   (the revise run sends `requestedByName`; older runs resolve the id through the people directory).
9. **Naming:** a deck is called by its document title everywhere (editor, dock chip, presenter, Active Now node and its
   "<name> · revision" nodes — platform `5869b29`/`40c12d1`); the spec's title is only the cover slide's text. An
   existing presentation keeps its name when a deck step writes into it. Where the spec title says something the
   name does not, it appears as a subtitle "Titled “…”" (editor byline, Present, run card — platform `0242644`; the
   Active Now pane from realtime-modules 0.87.0 `artifact.heading`, platform `f4b1606`, host `1d077270`).
10. **Active Now pane:** in the chat column the node pane gets the column's full height (the owner's "Sharing and
   requests" fold steps aside while a node is open); a card's "Preview could not be loaded" retries itself
   (2/5/15/30 s, and at once when the graph stream is healthy again) — Retry stays for a manual try.

Grounding is the same as before: the deck's cited sources plus any in `sources`; every slide cites a
source; `warnings` naming an added bullet that only repeats a kept line means a thin edit, not a success.
Decks drafted before platform `f100e61` cite the transcript as `dm:…`; the spec read and the edit rename it.

`POST /api/deck/revise {spec, instruction, …}` still exists but is **internal/deprecated**
(`Deprecation: true`, `Link: </api/deck/revise-run>`): a no-save preview of an edit to an unsaved spec.
Use it only between steps 2 and 3 on a draft that has no document yet; never to edit a saved deck.

## Saving as an editable presentation

- Fastest (listed in the explorer, opens in `PresentationEditor`, `revise-run` works): `node scripts/deck-preview.mjs --save audit-<name>`
  — the gateway create the dialog uses, then step 3 as `v1`, in one command, no browser.
- In the UI (listed in the explorer, opens in `PresentationEditor`): the UI's
  New document → Shape: Presentation → From a transcript / From a project document.
  It runs steps 1 → create row → 3 as `v1` (`useCreatePresentation.ts`). Name
  audit/test decks with the `audit-` prefix and report the id. Test ids (ui-components
  ≥ 2.38x, the dialog is "Create New Document" with Shape cards): `new-document-btn`,
  `doc-shape-presentation` (not `type-option-presentation` any more), `presentation-from`
  (select: `document` | `transcript`), `presentation-source` (select), `new-doc-title`,
  `new-doc-submit`; the editor URL lands in ≈ 9 s. A headless Playwright tab as `?as=frank`
  is the way to do it as the owner — the REST save below stores the revision but the row
  is not in the Documents list, so `revise-run` answers 403 `forbidden` for everyone.
- REST only: step 3 on a document id the gateway already created. On an id it
  did not, the revision is stored but the row is not in the Documents list.
- Edits: open `/documents/<id>` and ask the composer (it starts a `deck-revise` run; the run saves the
  revision), or by REST use the pipeline route above. Then
  "Download .pptx" and "Open in presentation view" (←/→ pages).

## `/deck` in chat

`/deck <what> --preview --from recording:<id>` (the recording picker inserts
the token) answers a `kind:'deck-preview'`, `persisted:false` card with slide 1
as an SVG thumbnail. `POST /api/chat/commands/deck/run` with
`{channel, text, argumentText, clientPostsCard:true}` returns that card and
posts nothing (`/deck` is `postCard:false`; a preview never starts a run).
Sending it from the composer DOES post a visible message as that person;
agents must not do that. Without `--preview`, `/deck` needs `documentId`.

## Known rough edges (loop 25, 2026-09-23)

- The `title` passed to the fixture route is a hint the model may ignore: from the Release plan it titled the deck
  "Release plan"; from the recording it used the hint verbatim. The saved deck's NAME is the document title
  (`--save <title>`), so rely on that, not on the fixture's `title`.
- The countable-instruction parser scopes "the title of slide 2 one word shorter" to the slide's word count, not the
  title (run `9eaee2c0`: "Slide: 15 → 13 words … Make it 14", refused). Use a field-scoped edit (`target`) or say
  "make the title one word shorter" with `--slide`.
- The idempotency key is the body's `requestId` (there is no `Idempotency-Key` header).
- A section slide can render as a bare title with its content in the notes.
- The transcript id the draft cites is `…-planning-transcript`; the recording is `…-planning-recording`. Pass the recording to `from.recordingId`, expect the transcript in `material`.
- Slide previews of a saved revision come from one `GET …/revisions/:rev/slides` (NFR #6); check that, not per-slide `.svg` URLs.

## Verify

- platform: `npx jest src/chat/__tests__/deckChatCommand.test.ts src/routes/__tests__/deck.test.ts src/deck/__tests__/deckFixture.test.ts src/deck/__tests__/deckRevise.test.ts`
- frontend: `npx vitest run src/components/doc-editor src/chat`
- The run-view deck card: `/pipelines/chat-agent-loop/runs/<runId>` → the
  `deck` step row (`data-testid="deck-output-card-<stepId>"`).
- The edit run card: `/pipelines/deck-revise/runs/<runId>` → the `write` row
  (`data-testid="deck-revision-output-card-write"`); frontend test
  `npx vitest run src/components/pipelines/stepOutputs`. The header must read Completed after the
  run AND after a reload (host `1d077270` makes run status monotonic; platform `e29e114` stops a late
  checkpoint put from turning the stored row back to running). A run row that still says running
  after it finished gets "resumed" by the next platform restart — check `resumeCount` before trusting
  a run's duration.
- The edit's claim is checked by the run itself since platform `056153d` (a "one word shorter" run on
  2026-09-23 had renamed "Managing release risk" to "Release risk management", same length, and its note
  said "one word fewer"). Still read `facts` on the write output / the fact chips on the cards, and treat a
  summary without `Measured:` on a countable instruction as a regression. Live evidence: run `dcc46dc5`
  (3 → 2 words, v7), `eaf73c9b` from the composer (2 → 1 word, v8, status line carries "Measured: …").
- A dev identity in the URL is the first name or its id: `?as=frank` and `?as=dev-frank` are the same person
  (host `f4d3f54b`; links the app builds always emit `?as=frank`). A value that names nobody is never silent:
  the tab keeps its identity and a warning Banner (`data-testid="dev-identity-notice"`) names the value, who the
  tab is, and the spellings that work — if you see it, you are not the owner and the deck is read-only.
- A run that failed with a REFUSAL — `deck-revise constraint-not-met: …`, `forbidden`, `revision-conflict`,
  `invalid-request` — is terminal (platform `9a1a491`: `error.errorCategory: 'Refused'`,
  `retryability: 'terminal'`). Do not retry or resume it: `POST …/resume` and `POST …/retry/<node>` answer 400
  with the refusal verbatim and "start a new run"; the run page shows "Refused (<code>):" + the message
  (`data-testid="refused-banner"`, "Not retryable" chip `refused-not-retryable`) and no Retry/Resume anywhere.
  Change the instruction and start a new run. An outage (`… (model unavailable)`, timeouts) stays retryable.
