# The agent lab stops taking the chat column — plan (2026-09-28)

Companion to `README.md` / `BRIEF.md` §4–5 (the lab as it shipped) and to
`docs/design/document-calls/CHAT-CALL-SHELF-PLAN.md` (the call shelf, which this plan follows as its pattern).

## What is wrong, in the user's words

"When I start a call with someone and then I run an agent command it totally takes over the chat window, and then I
don't see any activity or realtime updates as it's planning, and then I have to click *Back to chat* eventually to get
back to the chat… the agent thread takes over."

What happens today: `/agent …` → outcome `{ kind: 'run', lab: true }` → `MessagesPage` sets `?lab=<runId>` and, for as
long as it is set, renders `ChatLabShell` **in place of** the message list, the composer and — because the call shelf
lives in `ChatPanel`'s `dock` slot — the call. BRIEF §4 wrote that down as a feature ("the only place with the height
for all four is the column the conversation was in"). It predates the shelf. With a call docked, the swap hides the
people you are talking to; without one, it still hides the conversation and every realtime update for the 20–40 s the
planner takes, and the way back is a button.

## The redesign in one paragraph

A running agent loop is *a thing happening in this conversation*, exactly like a call, and it gets the call's three
tiers instead of the column: (1) a **card in the transcript** (`AgentRunCard`, which already exists) that appears the
instant the command is accepted and streams the phase — Planning… → the plan's steps → Running step 2 of 4 → Done / Failed
— with the budget meter and an **Open lab** action; (2) the **lab as a side pane** (`?panel=lab:<runId>`, the same
right column the call's People/Devices pane, the run pane and the work graph use) rendering `ChatLabShell` in a
pane-sized variant — status line, step rail, Stream | Terminal, the `›` prompt line; (3) the **pill above the
composer** (`ChatLabPill`, exists) whenever a loop is live and its pane is closed. The message list, the composer and
the call shelf never leave. `?lab=` is retired: an old link redirects to `?panel=lab:<runId>`.

## Why this shape

1. **Same pattern as the call, so the page has one idea, not two.** The call already solved "something live in this
   conversation" with card + shelf + pane (SPEC §2.2, §2.6; the shelf plan). A loop has no media, so it needs no shelf;
   card + pane is the whole of it. Two live things in one conversation (a call and a loop) coexist: the shelf above
   the composer, the pane on the right, the cards in the transcript — no fight for the column.
2. **The conversation stays the home.** Realtime updates (messages, the call card, presence, the loop card itself)
   keep rendering; the planner's silence is shown *on the card* ("Planning…", elapsed), not by hiding everything else.
3. **The pane is where detail belongs.** `ChatSidePanelRef.kind` is a free string with a host-side renderer registry
   (`ChatSidePanelProvider renderers`, the `sidePanel.kind === …` switch in `MessagesPage` ~3294), and the shelf audit's
   A4 already proved a pane opens without disturbing the shelf. Escape / close returns to the plain conversation and
   the loop keeps running (the pill says so).
4. **Nothing new on the wire.** The loop is still `GET /api/agent-loops/:runId` + the `/tail` EventSource
   (`useAgentLoop`); the card and the pane read the same hook. The `/agent` command's outcome already carries the
   run id and a card.

## Lanes and order

**Lane 1 — ui-components (worktree off origin main; next free version — origin is at ≥ 2.404.0 and another loop
cuts versions too; rebase before the release commit).**
1. `ChatLabShell` gets `variant?: 'column' | 'pane'` (default `column`, unchanged). `pane` fits a 400–560 px column:
   status line wraps (dot + status · model chip on one line, `42k / 200k` meter + iterations on the next), the step rail
   wraps, tabs stay, the LogStream fills the height, the prompt line is one row; `onBackToChat` is rendered as
   **Close** (the pane's own close also works). Story at 420 and 520 px in light and dark; vitest for the wrap classes
   and that every control is present in the pane variant.
2. `AgentRunCard` shows the live phase when given `phase: 'planning' | 'running' | 'waiting' | 'done' | 'failed' |
   'stopped' | 'budget'` plus `elapsedMs`, `steps` (with the running one marked), `contextTokens / contextBudgetTokens`
   (reuse `DotMeter` / `formatTokens`), and an `onOpenLab` action ("Open lab"). Keep the existing props working. Story
   for each phase; test that Planning shows the elapsed clock and no steps, Running shows the step rail with the
   running one, Done shows the outcome.
3. `ChatLabPill`: unchanged unless the pane needs a different label ("Open" → opens the pane).
4. Lint, tests (the `packaging.test.ts` failure is pre-existing), build; one release commit; push origin main;
   remove the worktree.

**Lane 2 — realtime-examples (this worktree `realtime-examples-wt-lab-pane`; `npm install` in `frontend/` here;
rebase onto origin main before every commit — the shelf fix lane is committing to `MessagesPage.tsx` and the hangout
files at the same time; keep your diff to the lab paths and expect to re-resolve).**
1. `frontend/src/chat/labPanel.ts` (new, beside `runPanel.ts` / `workGraphPanel.ts`): `{ kind: 'lab', id: runId }`,
   `labPanelRef(runId)`, `labRunIdOf(panel)`, and the `?lab=` → `?panel=lab:<id>` migration helper.
2. `MessagesPage.tsx`: the `/agent` outcome opens the pane (`openSidePanel(labPanelRef(runId))`) instead of setting
   `?lab=`; the `labRunId ? <ChatLabShell/> : <message list + composer>` swap is removed — the list and the composer
   always render; a `lab` renderer in the side-panel switch renders `ChatLabShell variant="pane"` fed by the same
   `useAgentLoop(runId)`; the pill above the composer shows for a live loop whose pane is closed and opens it; on
   mount, a `?lab=` in the URL is rewritten to `?panel=lab:<id>` once (`replace`). `openLoops` keeps remembering the
   loop per conversation as today.
3. The transcript's agent-run card (the private/shared run cards around `MessagesPage` ~2085 and the `agent-run`
   message metadata) gets the live phase from `useAgentLoop` for the runs whose id it carries, with **Open lab** →
   the pane. Only the runs in view subscribe (the cards are in the list; do not poll every historical run).
4. Pin the ui-components release (`npm install` in `frontend/`), `npm run typecheck` (never `tsc --noEmit`), vitest.
5. Tests (vitest, `frontend/`): a `MessagesPage.labPane` suite — `/agent` outcome opens `?panel=lab:<id>` and the
   composer slot + `chat-panel-dock-slot` are still in the DOM; Escape / close clears the pane and the pill appears;
   `?lab=x` on mount becomes `?panel=lab:x`; with the chat dock target registered (the call shelf) the pane opens and
   the dock slot stays. Extend `e2e/tests/calls/chat-call-shelf.spec.ts` (or a new `chat-lab-pane.spec.ts`) with: on
   a live DM call, send `/agent write a haiku about this call` → the shelf stays docked (`data-chrome="shelf"`), the
   run card appears in the transcript within 2 s with Planning…, the pane opens with `chat-lab-shell`, Escape closes
   it and the pill shows, the shelf never unmounted (same `call-dock` node). Coordinate the live check with the
   audit session (`realtime-modules-d0`) — it restarts `frontend-dev`; ask before you run it.
6. Docs: `README.md` "State at" gets a dated paragraph pointing here; BRIEF §4/§5's "replaces the message list +
   composer" gets a one-line correction with the date.
7. Commit on the worktree branch, rebase onto origin main, push to main (solo repo). Subject like
   `feat(chat): the agent lab is a side pane + transcript card; the conversation and the call shelf stay`.
   Every commit ends with the Co-Authored-By line the session uses.

## Out of scope

- Changing what the loop does, its wire contract, the planner, or Active Now.
- The composer's Agent/Terminal backdrop modes (BRIEF §8/§9/§11) — they wrap the composer only and are unaffected.
- The call shelf itself (owned by the shelf audit).

## Done means

- `/agent …` during a docked call: the shelf, the transcript and the composer stay; a card appears at once and
  streams the phase; the lab opens as the right pane; Escape/close returns to the plain conversation with the pill.
- `/agent …` with no call: identical, minus the shelf.
- Old `?lab=<id>` links still open the lab (as the pane).
- ui-components released and pinned; typecheck, unit tests and the new e2e green; both repos pushed.
