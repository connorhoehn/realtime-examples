# Pipelines page — seed, verification, current state

The directory at `/pipelines` (mockup: `PLAN.md` §0, workstreams §3). This file is WS-F's:
how to put the mockup's data on a running stack, how to prove the page against the mockup,
what shipped, and what still differs. `PLAN.md` §5 (WS-B) and §6 (WS-D) are the as-built notes.

## Shipped

| Piece | Where | SHA |
| --- | --- | --- |
| Platform data model (metadata, rollups, `/defs/generate`) | platform-api | `a582c30` |
| Host page on the catalog hook, grouped list, URL state (WS-D) | `frontend/src/components/pipelines/PipelinesPage.tsx` | `acdaecb0` |
| Docked agent composer: plan a draft / create and run (WS-E) | `frontend/src/components/pipelines/PipelinesComposerDock.tsx` | `e51d2d31` |
| Seed (mockup rows + real runs behind the pills) | `scripts/seed-pipelines-scenario.mjs` | `0aed7945`, then this stream |
| Visual spec + audit surfaces (WS-F) | `frontend/e2e/pipelines-visual.spec.ts`, `scripts/dev/visual-audit.mjs` | this stream |
| Presence: who has a pipeline open — avatars on the row and in the editor's top bar (NFR #128) | `frontend/src/components/pipelines/hooks/usePipelinePresence.ts` | `cafe19eb`, `c921f371` |

Pins at verification: `@connorhoehn/ui-components` 2.383.0 (`a9e3a773`), `@connorhoehn/realtime-modules`
0.88.0 (`96657043`). The list is the library's `PipelinesListView`; the composer is the library's
`RichChatComposer` in a `FloatingComposerDock`.

## Seed

```sh
node scripts/seed-pipelines-scenario.mjs            # as dev-connor, backdated to the mockup's times
node scripts/seed-pipelines-scenario.mjs --owner dev-alice --no-backdate
```

Needs platform-api on `:13001` and DynamoDB-local on `:18000` (`DDB_TABLE_PREFIX` when the stack runs
against the shared tables). Idempotent: every step looks before it writes, and it deletes nothing.

What it produces, and how:

- **"Presentation edit" · 1 of 5 failed · 29m ago** — five real `deck-revise` runs through
  `POST /api/pipelines/deck-revise/runs` with an inline two-node graph (a passthrough `transform`
  completes; a `condition` whose expression the executor cannot evaluate fails), four completed and one
  failed, newest completed. The rollup row (`pipeline-run-rollups`, PK `pipelineId`) is written by the
  platform's run-rollup subscriber from the runs' own events; the seed then back-dates the run rows
  and rewrites the rollup from them so the pill reads like the mockup. That is the only raw table write.
- **"Agent loop" · Failed · 10h ago** — one failed `chat-agent-loop` run, back-dated ten hours.
  platform-api registers `chat-agent-loop` **lazily**, inside the first `/agent` chat-command run of a
  pod process (`chatCommandRegistry.ts`; PLAN §5.1), so a freshly started pod does not list it. When the
  directory lacks it the seed stores a copy of the row for the owner (name, description, `agents` group,
  route) so the mockup's row exists. Consequences: the row is a stored definition, not `readOnly`, so its
  "⋯" menu carries Rename / Archive / Delete; and once the pod has registered the real system row, the
  copy shadows it for that owner — `DELETE /api/pipelines/defs/chat-agent-loop` (as the owner) restores
  the system row.
- **"ZZ scratch live output test" · Draft** — a stored `experiment` draft, `origin.kind: 'blank'`.
- The other nine system rows already exist; nothing to seed.

The seed prints the directory as the page groups it, the seeded ids, and the "View run" URL of the
failed run.

## Verify

```sh
cd frontend && npx playwright test e2e/pipelines-visual.spec.ts --project=chromium --workers=1
# screenshots: frontend/e2e/test-results/pipelines-visual/ (PIPELINES_SHOTS=<dir> to move them)

node scripts/dev/visual-audit.mjs --out <session scratchpad> --surfaces pipelines-list,pipelines-composer
# contact sheet + report.md under <out>/visual-audit/<run>/; or `/visual-audit` from the CLI
```

The spec is not a pixel diff. Per viewport (1640×960 — the mockup's — and 1280×720) and theme (light,
dark, stamped on `<html data-theme>` before boot and asserted after load) it screenshots six states —
all pipelines, a group collapsed, a row hovered, the row "⋯" menu, the Filter popover, the composer
focused with the mockup's sentence typed (never sent) — after every CSS transition has finished, checks
there is no horizontal scroll and no console error, and then asserts the data the mockup shows against
the platform's own `GET /api/pipelines/defs?include=rollup`: every work type is a group with that many
rows and the count badge says so, the deck-revise pill reads `<failed> of <recent> failed · <rel>`, the
Agent loop pill reads `Failed · <n>h ago`, the draft and a system row read "Draft" / "Published", the
hovered row's second line is the platform's `route` joined with " → ", and "View run" on the Agent loop
lands on `/pipelines/chat-agent-loop/runs/<rollup.lastRunId>`. Rows the API returns that the page cannot
place (no `status`) are reported as an annotation, not passed over.

The audit adds the measurements the spec does not make: `page-scroll` (the window must not scroll —
the list scrolls, the composer stays docked), `horizontal-overflow`, dock geometry and contrast for
the composer surface, and the contact sheet a reviewer looks at beside the mockup.

WS-D's own `e2e/pipelines-list.spec.ts` covers the wiring (one list read, zero `/runs` probes, an
injected run event flips a pill without a request, URL state, Rename / Delete reach the server).

## Against the mockup (2026-09-23)

Matches: the sub-nav; "Pipelines" + count chip, "⋯", Templates, Start from blank; search / Filter /
"Group: Work type"; the three groups in order with count badges; per-row icon, name, pill (green
Published, gray Draft, orange "1 of 5 failed · 29m ago", red "Failed · 10h ago"), second line; hover
shows "▶ Open" and the route line; "View run" on the failed row; the "⋯" menu; the docked composer
with "Agent ▾ ⌥2", the "All pipelines" reference chip, "/ commands", "Draft only ▾", "Create draft →"
(primary once there is text); light and dark; both viewports without horizontal scroll.

Fixed in this stream (host): the window scrolled by 40px at both viewports — the page's
`100dvh − chrome` box did not subtract the shell's content padding (`pt-4 pb-6`), so the composer sat
below the fold at 1280×720; "Create draft → →" — the label carried an arrow and the library's send
button draws one; the composer showed the full eight-control formatting strip where the mockup shows
none — now the library's `compact` preset (B, I, link, list), the docked-card design.

Still different (none are this page's):

- The workspace sidebar: at the first run it was the expanded panel; by the final run `AppLayout` (another
  stream's in-flight `sidebarSurfaceFor` change, uncommitted at the time) showed the mockup's collapsed rail.
- Row descriptions are the platform's full sentences, truncated; the mockup has one-liners.
- ~~The count chip is the API total~~ Fixed (host, 2026-09-23): the chip is the library's default — the rows
  listed — so a status-less definition (`active-now-presentation-agent`, the Active Now seed) is neither
  shown nor counted, and the group counts sum to it. WS-D's e2e pins the drafts + published count.
- ~~The Filter popover does not paint.~~ Fixed (ui-components 2.384.0, pinned 2026-09-23): `FilterPopover` is
  now a portalled `InlinePopover` (the ⋯ menu's machinery — collision-aware, focus-trapped, `role="dialog"`),
  so the toolbar row's `overflow: auto` no longer clips it; `filter-popover-painted` reads `yes` at both viewports.
- **The app header overflows at 1280 wide** by 7px (its right-hand cluster — Connected pill, address, Call,
  Transcribe, theme, Sign out, menu — ends at x=1287), so the document scrolls sideways at 1280×720 on
  every page. The shell's, not this page's: the spec asserts no sideways scroll inside `pipelines-page` and
  reports the document's as the `document-overflow-x` annotation.
- The list has no card frame (the mockup draws a border + radius around toolbar and groups).
  `PipelinesListView` has `frame="card"` since 2.384.0; the host does not pass it yet.
- "View run" also appears on the orange "1 of 5 failed" row (the mockup has it only on the red one) —
  WS-D's choice: a warning pill has a `lastRunId` too.
- The composer's strip still shows four formatting controls; the mockup shows attach and "+" only.
  There is no `toolbar: 'none'` preset.
- Extra rows for `dev-connor` beyond the twelve: other streams' `/generate` drafts
  (`agent-create-pipeline-*`, more of them every audit pass), `audit-rollup-probe` (WS-B's live probe,
  group "Other"), and the status-less Active Now row. Data, not the page.

## Known gaps

- `chat-agent-loop` is only a system row after a `/agent` run; until platform-api registers it
  statically (PLAN §5.1's open item) the seed's stored copy stands in, with the shadowing described above.
- The relative times drift: the seed back-dates once, so "29m ago" reads "47m ago" eighteen minutes
  later. Re-running the seed keeps what is there (it is idempotent) — a fresh mockup-exact pill needs
  the rollup rewritten with a new `now`, which the seed does not do on its own.
- `frontend/e2e/pipelines-visual.spec.ts` fails on any page error, including one another agent's
  half-saved file causes under Vite's hot reload; re-run when the tree is quiet.
