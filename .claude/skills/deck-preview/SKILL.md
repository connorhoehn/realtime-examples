---
name: deck-preview
description: Turn mock project or transcript data (the seeded Release plan document, a planning-call recording) into a representative slide deck, preview it without writing anything, and optionally save it as an editable presentation document with a real .pptx. Use when asked for "a quick deck/visual from this meeting or project", to check the deck path, or to seed a presentation for a demo.
---

# Deck preview: material → preview → presentation document

The whole path already exists on platform-api (`:13001`). Do not hand-build
slides, SVGs or `.pptx` files; call these routes in order and stop at the
step you need. Routes: `platform-api/src/routes/deck.ts`,
`platform-api/src/routes/documentRevisions.ts`.

| Step | Call | Writes? |
|---|---|---|
| 1. Draft | `POST /api/deck/fixture {from:{recordingId?,documentId?,personId?},title?}` → `{spec, source, reason?, warnings, material}` | no |
| 2. Preview | `POST /api/deck/preview {spec}` → `{title, slideCount, slides:[{id,title,svg}], warnings}` | no |
| 2b. Revise | `POST /api/deck/revise {spec, instruction, slideId?, sources?:[{kind:'document'\|'transcript'\|'recording', id}]}` → `{spec, summary, changedSlideIds, warnings, source:'model'}` | no |
| 3. Save | `POST /api/documents/<id>/revisions {spec, label?, transcriptIds?}` → 201 `{revision:{id:'vN', slideCount, sizeBytes, slides}}` | yes |
| 4. Read back | `GET …/revisions`, `…/revisions/vN/spec`, `…/revisions/vN/file` (.pptx), `…/revisions/vN/slides/<slideId>.svg` | no |

## Auth (local dev)

The platform runs with `SKIP_AUTH=true` and reads `sub` from an unsigned JWT:

```sh
b64(){ printf '%s' "$1" | base64 | tr -d '=\n' | tr '+/' '-_'; }
T="$(b64 '{"alg":"none","typ":"JWT"}').$(b64 '{"sub":"dev-frank","email":"frank@local"}').x"
```

## Mock material

Seed it with `node scripts/seed-active-now-scenario.mjs` (idempotent). Ids use
the local day, e.g. for 2026-09-22:

- transcript: `active-now-2026-09-22-planning-recording` (Connor + Frank call;
  `GET /api/recordings?limit=50` as `dev-frank` lists it)
- project doc: `active-now-2026-09-22-release-plan` ("Release plan")

## Honest labelling (check it, never strip it)

- `source: 'model'` means Claude wrote the draft. `source: 'fixture'` means it
  was folded offline; the deck title starts `[deck-fixture]`, the cover
  eyebrow says "Built offline from local material", and `reason` says why.
  `reason` mentioning stale credentials → `tilt trigger claude-creds-extract`
  (Tilt on `--port=11350`), then retry.
- Every slide cites its source; `warnings` lists uncited material. A
  transcript is cited by its participants ("Call with Connor Hoehn & Frank
  Davis"), never the wire lobby id.

## Revising with an instruction (the editor's agent box)

`/api/deck/revise` applies one instruction to one slide (`slideId`) or the whole
deck, grounded in the text of the deck's cited sources plus any in `sources`.
It keeps slide ids, validates the result like any spec, and never falls back:
503 (model unavailable; `reason` says why — stale credentials →
`tilt trigger claude-creds-extract --port=11350`) or 502 (the edit broke a rule
or cited something it was not given), each with no spec. `warnings` may name an added bullet that only repeats a
line the deck kept — the prompt asks for new information, so treat that as a thin edit, not a success. Decks
drafted before platform `f100e61` cite the transcript as `dm:…`; the spec read and revise rename it, and the next
save stores the human title. Nothing is saved;
the editor applies the spec and Save writes the revision. In the UI this is the
composer under the slide stage (This slide / Whole deck).

## Saving as an editable presentation

- Preferred (listed in the explorer, opens in `PresentationEditor`): the UI's
  New document → Presentation → From a transcript / From a project document.
  It runs steps 1 → create row → 3 as `v1` (`useCreatePresentation.ts`). Name
  audit/test decks with the `audit-` prefix and report the id.
- REST only: step 3 on a document id the gateway already created. On an id it
  did not, the revision is stored but the row is not in the Documents list.
- Edits: open `/documents/<id>`, ask the agent box (or open "Edit slide details"), "Save as vN" (201), then
  "Download .pptx" and "Open in presentation view" (←/→ pages).

## `/deck` in chat

`/deck <what> --preview --from recording:<id>` (the recording picker inserts
the token) answers a `kind:'deck-preview'`, `persisted:false` card with slide 1
as an SVG thumbnail. `POST /api/chat/commands/deck/run` with
`{channel, text, argumentText, clientPostsCard:true}` returns that card and
posts nothing (`/deck` is `postCard:false`; a preview never starts a run).
Sending it from the composer DOES post a visible message as that person;
agents must not do that. Without `--preview`, `/deck` needs `documentId`.

## Verify

- platform: `npx jest src/chat/__tests__/deckChatCommand.test.ts src/routes/__tests__/deck.test.ts src/deck/__tests__/deckFixture.test.ts src/deck/__tests__/deckRevise.test.ts`
- frontend: `npx vitest run src/components/doc-editor src/chat`
- The run-view deck card: `/pipelines/chat-agent-loop/runs/<runId>` → the
  `deck` step row (`data-testid="deck-output-card-<stepId>"`).
