# One composer for chat and documents — plan (2026-09-28)

Same abbreviations as `docs/design/document-calls/`: **UI** = ui-components, **RM** = realtime-modules, **RE** = this
repo (`frontend/`), **AC** = the aws-agentcore portal (`/Users/dev/Projects/aws-agentcore/portal`). Line
numbers are as of RE `6e30c5d8` and UI `38bd0ab9` (2.405.2); re-grep before editing, two other lanes are moving
these files.

## What changes, in one paragraph

The compose box on `/social/chat/dm/dev-hank` and the one on `/documents/<id>?type=page` are both
`RichChatComposer` underneath, but configured by two page-local wrappers that have drifted into two different
products. The DM one (`MessagesPage.tsx:4167–4294`: RE `ChatColumnSurface` → RE `RichChatSurface` →
`RichChatComposer collapseWhenIdle`, default `modeControl="tabs"`, `toolbar="full"`) is one line when idle and
expands on focus. The document one (`DocumentComposerDock.tsx:636–727`: `FloatingComposerDock` → `RichChatComposer
modeControl="menu" toolbar="editor"`, never collapsed) is the AC initiative card, with workflows, a context chip,
a task strip, comment hand-off and reply, and page actions. Both become **one UI composite, `ContextComposer`**,
whose default look is the DM one (one collapsed line — mode pill, placeholder, Send — that expands to the full
card on focus, typing or a reply and folds back when empty and blurred) and whose feature set is the document
one's, with each feature gated by a `context` (what the composer is attached to) so a DM never shows "Make a deck"
and a document never shows "Share a document". The call shelf stays where it is: rendered by the host directly
above the composer, not inside it.

## Why this shape (read before touching code)

1. **Base: UI `AgentComposerDock`, generalised — not `DocumentComposerDock`, not a new composer.**
   `AgentComposerDock` (UI `src/components/social/AgentComposerDock.tsx`, added 2.403.0, CHANGELOG line 140) is
   already the library preset the document dock hand-builds: `ComposerDockPlacementContext` pinned →
   `FloatingComposerDock` → `RichChatComposer` with `modeControl="menu"`, `toolbar` editor|compact, mode shortcuts
   and triggers, a `Workflow ⌄` menu, and an `onSend` that strips Agent mode's `/agent ` prefix and re-matches the
   command. AC renders it twice (`portal/src/pages/projects/InitiativeComposer.tsx:84`,
   `portal/src/pages/search/SearchComposer.tsx:80`). `DocumentComposerDock` is mostly RE app state (agent-edit
   HTTP, run status, run drafts, comment stores) wrapped around the same JSX, so its JSX is what moves and its
   state stays in RE as a hook. `RichChatComposer` already has every visual we need, including the collapse
   (`collapseWhenIdle`, `RichChatComposer.tsx:590`, state at 1991 and 2097; one-row pill at 2685) — so this is a
   composition job plus two small composer props, not new editor code.
   Name: `ContextComposer`, because the thing that varies between hosts is the context it is attached to (a
   conversation, a page, a work item). `AgentComposerDock` stays exported as a thin preset over it
   (`context.kind: 'initiative'`, console off) so AC keeps compiling; mark it deprecated in the CHANGELOG.

2. **One look: collapsed = the DM's idle row; expanded = the menu card.** Collapsed is exactly today's DM idle row
   (mode pill · references · one-line placeholder · Send). Expanded uses `modeControl="menu"` (`Agent ⌄`) and
   `toolbar="editor"` (B, I, code, link, list, quote, attach │ Workflow ⌄, `/ commands`) — not the DM's tabs.
   Reasons: the menu is smaller than the tabs row (it keeps the "small" the user likes), it carries disabled modes
   with their reasons and the page actions (`moreActions`) without extra rows, and it is what AC already ships, so
   AC parity comes for free. Emoji stays on the strip for a conversation (`allowEmoji`); check the `editor` preset
   draws it and add it there if not. Nothing else is a per-host look choice: no `modeControl`, `toolbar`,
   `density` or `collapseWhenIdle` pass-throughs on the composite (the composite's
   `presentation: 'compact' | 'document'` from `AgentComposerDock` stays for width only).
   **Untested combination:** no current host runs `collapseWhenIdle` with `modeControl="menu"` +
   `toolbar="editor"` (the `docked` branch, `RichChatComposer.tsx:2066`); `RichChatComposerIdleCollapse.test.tsx`
   runs `compact`. Lane 1 starts by making that combination correct.

3. **Expansion is the composer's, plus one host override.** Collapsed today means: not engaged, empty, no status,
   no process, no staged file, no command, no notice (`RichChatComposer.tsx:2097`). A reply quote, a comment
   hand-off, a workflow chip or a task strip is host content the composer cannot see, so the DM reply would sit
   above a collapsed row. Add `RichChatComposer.expanded?: boolean` (host forces the full card; `false`/absent =
   today's rule). The composite sets it whenever it renders anything in its `above`/`strip` rows (reply,
   hand-off, error, model-unavailable, offline, task strip). One state machine, in one file, tested once.

4. **The console crossfade is the composite's, one rule for both.** Today the DM wraps the composer in RE
   `ChatColumnSurface` (UI `ChatColumnBackdrop`, dark on Agent/Terminal, drift while `working`); the document
   passes `backdropTone={busy ? 'auto' : 'none'}` (plain unless a run is in flight,
   `DocumentComposerDock.tsx:679`). Pick the DM rule for both — the box changes surface when Enter stops being a
   message — and have `ContextComposer` wrap itself in `ChatColumnBackdrop` (`mode`, `working` props).
   `ChatColumnSurface.tsx` is deleted. The collapsed row stays plain, which the composer already does
   (`consoleSurface`, `RichChatComposer.tsx:2164`). The AC preset keeps `console: false` so AC does not change
   look by accident.

5. **The call shelf is the host's slot, not the composer's (keep it).** Both hosts already place `CallDock` above
   the composer: `ChatPanel dock={chatCallShelf}` (`MessagesPage.tsx:4165`, shelf built at 1376; UI
   `ChatPanel.tsx:98` and 2980) and the editor footer `<>{callDock}{composer}</>`
   (`DocumentEditorPage.tsx:2469`, 2543, 2627; `CallDockBinding.tsx`; UI `EditorShell.tsx:414`). Keep that.
   Reasons: the chat shelf is a portal host that `HangoutOverlay` re-parents `<video>` nodes into
   (`HangoutShelfDock.tsx`, rendered at `HangoutOverlay.tsx:2525`), and the composer remounts per channel
   (`key={channel}`) and re-lays out on every expand — the shelf must never ride that lifecycle. The shelf is
   also shown while the composer is replaced (comment reply field), and it has its own drop target
   (`VideoDockSlot`) that is not a composer concern. Folding it in buys nothing both hosts do not already have.
   The in-flight `AgentComposerDock.dock` prop (uncommitted in the UI main checkout, see Coordination) is for
   AC hosts with no slot of their own; RE never passes it. `ContextComposer` does not take a `dock` prop — if AC
   needs one, the AC preset keeps it.

6. **Context decides what may render; a callback decides whether it is wired.** A feature renders only when the
   context allows it AND the host passed its callback. That double gate is the point: a DM host that happens to
   pass `onMakeDeck` still gets no "Make a deck", and a document with no conversation gets Chat off with a
   reason rather than a dead Send.

   ```ts
   type ComposerContext =
     | { kind: 'conversation'; id: string; title: string; dm?: boolean }
     | { kind: 'document' | 'work-item' | 'diagram'; id: string; title: string }
     | { kind: 'initiative' | 'search'; id: string; title: string };  // AC, later
   ```

   | | conversation (DM / room) | document (page) | work-item (Brief tab) | diagram | initiative / search (AC) |
   |---|---|---|---|---|---|
   | Modes | Chat, Agent | Chat, Agent, Terminal (off + reason until a loop is attached) | as document | Chat; Agent off + `DIAGRAM_AGENT_UNAVAILABLE` | Agent; Chat off + reason unless `onChat` |
   | Context chip | none (the thread is the context); work refs as chips | title (removable) | "This work item" | diagram title | subject / records |
   | Commands | chat registry (`chatCommandsToComposer`) + argument picker | `documentDockCommands` + `/workflow` | as document | `/doc` listed disabled | host list |
   | @mentions | yes, membership-aware (`onMentionNonMember`) | yes | yes | yes | host |
   | Attachments / emoji / link | yes / yes / yes | Chat mode only / yes / yes | as document | as document | host |
   | Reply | message quote (`QuoteBlock`) | margin-comment reply (field swap) + "Ask agent" hand-off | as document | as document | — |
   | Workflows ⌄ | no | yes (`useRunDraft`) | yes | yes (diagram kind first) | yes |
   | Task strip | agent-loop `processes` + lab pill | page task (`TaskStrip`) | as document | as document | host |
   | Page actions (`Agent ⌄` → Make a deck) | no | yes | no | no | no |
   | Share a document / send options | yes | no | no | no | no |
   | Offline banner, model-unavailable | offline | model | model | model | host |

   The table lives in UI as a pure `composerContextPreset(context)` (modes, default disabled modes and reasons,
   placeholders, chip label, which optional rows are allowed) so it is testable without a DOM and AC adds a row
   rather than a wrapper. The words that are RE's (`EDITOR_SUBMIT_LABELS`, `CHAT_UNAVAILABLE_REASON`,
   `editorModeHints`, `CHAT_COMPOSER_MODES` in `frontend/src/chat/composerModes.ts`) stay in RE and are passed in;
   the library supplies defaults only.

   **Workflow is not a fourth mode.** The user listed "Chat | Agent | Terminal | Workflow". Today Workflow is a
   command chip (`/workflow <pipeline>`) plus the `Workflow ⌄` menu that turns Send into "Prepare run"
   (`DocumentComposerDock.tsx:369–375`, 688–717). Adding it to `ComposerMode` would change a type every UI and AC
   consumer switches on, for a behaviour the chip already expresses. Keep it a menu; revisit only if it needs its
   own surface.

7. **The wrappers go; the app state stays, as hooks.** What the page-local components do that is not JSX is app
   wiring that talks to RE/RM transports: agent-edit (`requestAgentEdit`), `useAgentRunStatus`,
   `usePipelineCatalog` / `useRunDraft`, comment hand-off and reply stores, deck drafting, people/document search,
   channel uploads with the abort-on-leave guard (`RichChatSurface.tsx:139–302`). That becomes two RE hooks that
   return `ContextComposer` props — `useDocumentComposer(...)` (from `DocumentComposerDock.tsx:316–634`) and
   `useConversationComposer(channel, …)` (from `RichChatSurface.tsx`) — and the components
   `DocumentComposerDock.tsx`, `RichChatSurface.tsx` and `ChatColumnSurface.tsx` are deleted. The pure helpers
   (`pageTaskReport`, `taskStatusOfRun`, `pageAgentInstruction`, `documentDockCommands`,
   `DIAGRAM_AGENT_UNAVAILABLE`) move to `frontend/src/chat/documentComposer.ts` with their tests. Keep the hosts'
   test ids (`rich-chat-surface`, `page-composer`, `page-composer-dock`, `page-task-strip`,
   `page-composer-workflow*`, `page-action-make-deck`, `composer-offline`, `share-document-open`) by passing
   `data-testid`/`composerTestId`, so e2e (`e2e/tests/calls/document-call.spec.ts`) and the audit script keep
   their selectors.

8. **Comment reply swaps the field; the composite allows that.** In a document, a margin card's Reply replaces the
   editor with RE `CommentReplyField` (`DocumentComposerDock.tsx:648–662`) and restores the draft after. The
   composite takes `replacement?: ReactNode` (renders in the composer row instead of `RichChatComposer`, keeping
   `above`, `strip` and the frame) — the draft snapshot/restore logic stays in `useDocumentComposer`.

## Lanes and order

**Lane 0 — wait.** Do not start until the two RE lanes in Coordination have landed on `origin/main`, and the
uncommitted `AgentComposerDock` change in the UI main checkout has been released or abandoned (ask; do not build on
someone's working tree).

**Lane 1 — UI (fresh worktree: `git -C ../ui-components fetch && git -C ../ui-components worktree add
../ui-components-wt-one-composer origin/main`).**
1. `RichChatComposer`: `collapseWhenIdle` correct under `modeControl="menu"` + `toolbar="editor"` (pill, chips,
   placeholder, Send on one row; expands to the docked card; the mode menu opening does not collapse it — reuse
   the portal-focus rule from CHANGELOG line 1402). Add `expanded?: boolean`. Tests in
   `RichChatComposerIdleCollapse.test.tsx`: menu+editor collapsed/expanded; `expanded` forces the card;
   focus-in → expand, type → stay, clear + blur → collapse (one tick), a staged file / command / status keeps it
   expanded, menu open keeps it expanded.
2. `ContextComposer` (`src/components/social/ContextComposer.tsx`, static on `…/social/rich-composer`, lazy on the
   root barrel like `AgentComposerDockLazy.tsx`): forced `pinned` → `FloatingComposerDock` (`above`, `strip`) →
   `ChatColumnBackdrop` (`mode`, `working`, `console` default true) → `RichChatComposer` with the fixed preset in
   "Why" §2, `collapseWhenIdle` on, `expanded` derived per §3, `replacement` per §8. Props: `context`, the
   `AgentComposerDock` surface (`modes`, `disabledModes`, `modeUnavailableReasons`, `modePlaceholders`,
   `references`, `commands`, `onCommand`, `workflows`/`onWorkflow`, `draft`/`defaultDraft`/`draftKey`, `onSend`,
   search/mention/attachment props, `processes`, `sendOptions`/`onSendOption`, `moreActions`, `toolbarExtras`,
   `status`), plus `above`, `strip`, `reply` (`{ author, quote, onDismiss }` → `QuoteBlock`), `working`.
   `composerContextPreset(context)` exported beside it.
3. `AgentComposerDock` re-implemented as `ContextComposer` with `context.kind` `initiative`, `console={false}`,
   its current defaults; its tests (`AgentComposerDock.test.tsx`, `AgentComposerDockArgumentPick.test.tsx`)
   pass unchanged — that is the AC compatibility proof.
4. Tests: `ContextComposer.test.tsx` — gating per row of the table (a `conversation` never renders
   `page-action-*`, Workflow ⌄ or a context chip even with the callbacks passed; a `document` never renders
   send options or `toolbarExtras` marked conversation-only; `diagram` shows Agent disabled with the reason;
   Chat off with a reason when no `onSend` for chat); collapse ↔ expand with `reply`/`strip`/`above`; the backdrop
   switches with `mode` and not while collapsed; `replacement` keeps `above`/`strip`. `composerContextPreset`
   unit tests. Stories `Social/ContextComposer`: Conversation, Document, WorkItem, Diagram, Initiative — each
   collapsed and expanded, light and dark, plus "With a call shelf above" in a `ChatPanel` and in an
   `EditorShell` footer (a static `CallDock`).
5. `npm run lint`, `npm test` (the `packaging.test.ts` failure is pre-existing since 2.398.0), `npm run build`.
   Release as ONE commit in the repo's convention (`release 2.X.0: ContextComposer …; dist`, CHANGELOG entry,
   package.json bump, rebuilt dist). Version: read `git show origin/main:package.json` right before releasing and
   take the next free minor — at plan time origin is 2.405.2, so **2.406.0** unless someone has released since.
   Rebase on `origin/main` before the release commit; push `origin main`; remove the worktree.

**Lane 2 — RE frontend (main checkout, after rebasing on main).**
1. Pin `@connorhoehn/ui-components` in `frontend/package.json` to the release commit hash; `npm install` in
   `frontend/`.
2. `frontend/src/chat/documentComposer.ts` (pure helpers moved, §7) and
   `frontend/src/components/doc-editor/useDocumentComposer.ts`; `frontend/src/components/social/useConversationComposer.ts`.
3. `DocumentEditorPage.tsx:2470–2488`: `<ContextComposer context={{ kind: isDiagramDoc ? 'diagram' : onBriefTab ?
   'work-item' : 'document', … }} {...useDocumentComposer(…)} data-testid="page-composer-dock"
   composerTestId="page-composer" />`; the footer stays `<>{callDock}{composer}</>`.
4. `MessagesPage.tsx:4166–4294`: `composer={<ContextComposer context={{ kind: 'conversation', id: activeChannel,
   title: conversationName, dm }} {...useConversationComposer(…)} reply={replyTo…} above={offline banner}
   processes={composerProcesses} working={conversationWorking} … />}`; `dock={chatCallShelf}` unchanged.
   `CHAT_COMPOSER_MODES` stays the conversation's mode list.
5. The other `RichChatSurface` callers move to `ContextComposer` with `context.kind: 'conversation'` and no modes
   (no pill): `AskTranscriptColumn.tsx:169`, `DocumentChatPanel.tsx:939`, `HangoutOverlay.tsx:2198` (the
   call-chat composer). Then delete `RichChatSurface.tsx`, `ChatColumnSurface.tsx`, `DocumentComposerDock.tsx`.
6. Tests: migrate `DocumentComposerDock.test.tsx`, `.strip`, `.workflow`, `.commentHandoff`, `.replyMode` to render
   `ContextComposer` via `useDocumentComposer` (same assertions, same test ids); `RichChatSurface.test.tsx` →
   `useConversationComposer.test.tsx`; drop `ChatColumnSurface.test.tsx` (covered in UI); keep
   `composerModes.test.ts`; re-run `MessagesPage.activeNow`, `MessagesPage.callShelf`, `DocumentChatPanel*`,
   `HangoutOverlay.call-chat-composer`, `HangoutOverlay.shelf-dock`. New: a MessagesPage test that the DM
   composer is collapsed on arrival, expands on Reply, and that the shelf stays in `chat-panel-dock-slot` above
   `chat-panel-composer-slot` through expand/collapse.
7. `scripts/dev/visual-audit.mjs` `DM_HOOKS.modeLabel` (line 327) reads the tabs; point it at the menu label.
8. `npm run typecheck` (never `tsc --noEmit`), `npx vitest run` on the touched suites, `npm run build`.
9. Live check (stack up: `:15174` frontend, `:13001` platform, `:18080` gateway; if it is not up, say so and do not
   spend time bringing it up): `/social/chat/dm/dev-hank?as=connor` and `/documents/<id>?type=page`, each with a
   call docked above the composer (DM: two contexts, call dev-hank, callee opens the DM; document: start the
   document call), 1280×720 and 1640×960, light and dark, collapsed and focused —
   `node scripts/dev/visual-audit.mjs --run one-composer --surfaces dm-chat,dm-agent,page-editor,diagram-editor
   --themes light,dark --viewports 1640x960,1280x720` for the no-call pass and a Playwright probe for the in-call
   pass. The two composers must read as the same component: same idle row height, same card when expanded, shelf
   flush on top.
10. Commit on `main` (solo project, no PRs), e.g. `feat(composer): one composer for chat and documents —
    ContextComposer, compact by default (ui-components 2.406.0)`; push.

## Coordination (verbatim)

Two other agents are editing realtime-examples right now — a fix lane in frontend/src/pages/MessagesPage.tsx,
frontend/src/components/hangout/*, HangoutDomainProvider.tsx, and a lab-pane/agent-document lane (worktrees) in
MessagesPage (the `lab` side pane, AgentRunCard) and gateway src/; the composer lane must start after both have
landed and rebase on main; ui-components work always in a fresh worktree off origin main, next free version,
rebase before release.

Also at plan time: the UI main checkout has an uncommitted change to `AgentComposerDock.tsx` (+ its test) adding
`dock` and `modes`, and there are worktrees `ui-components-wt-conversation-call` and `ui-components-wt-doc-pane`.
Lane 1 builds on whatever of that has reached origin main and must not touch the main checkout.

## Out of scope (do not start these)

- aws-agentcore changes themselves. Note only: once the release is pinned there, `InitiativeComposer` and
  `SearchComposer` keep working on the `AgentComposerDock` preset; moving them to `ContextComposer` with
  `context.kind: 'initiative' | 'search'` is a later one-line change each, and `ExplainComposer`
  (`portal/src/pages/distillation/ExplainComposer.tsx:62`, a hand-built `FloatingComposerDock` + `RichChatComposer`)
  is the one AC wrapper that should also move.
- The call shelf internals (`CallDock`, `CallDockBinding`, `HangoutShelfDock`) — audited separately.
- RE's other editor docks (`PresentationComposerDock`, `AllDocumentsComposerDock`, `PipelinesComposerDock`) — they
  should follow the same way later; not in this pass.
- A `Workflow` composer mode (see §6).
- Moving `useChatAttachmentUpload` / people search into RM.
- Cloud infrastructure.

## Done means

- The DM and the document page render the same `ContextComposer`: on arrival both are one line (mode pill,
  placeholder, Send); focus, typing, a reply or a hand-off expands both to the same `Agent ⌄` card; empty and
  blurred, both fold back.
- A DM shows no Workflow, page actions or context chip; a document shows no Share a document or send options; a
  diagram shows Agent off with its reason.
- Agent/Terminal crossfade the box to the console surface on both; the idle row stays plain.
- A call docked in either place sits flush above the composer and does not move or remount when the composer
  expands or collapses.
- `DocumentComposerDock.tsx`, `RichChatSurface.tsx`, `ChatColumnSurface.tsx` are gone; AC's `AgentComposerDock`
  tests pass unchanged.
- UI released at the next free minor and pinned; typecheck, tests and build green in both repos; live screenshots
  of both URLs at both sizes and themes with a call docked; both pushed.

## Amendment 2026-09-28 22:30 — after ui-components 2.406.1

- **`dock` and `modes` are part of `ContextComposer`'s first release.** ui-components 2.406.1 (`e9b592eb`) added both to
  `AgentComposerDock` for aws-agentcore: `dock` renders the call shelf above the composer where the host has no
  `ChatPanel`/`EditorShell` slot of its own (their initiative, document and search pages); `modes` restricts the mode set
  per context (search = agent only; initiative/document = agent + chat; computer lab = terminal). Fold both into the
  composite: `dock?: ReactNode` rendered by the composite above its row when given, and `modes?: ComposerMode[]` derived
  by the context preset by default and overridable. realtime-examples keeps the host-slot placement (the portal-host
  reason in §2 stands; do not pass `dock` there). The wrapper keeps its test ids `<id>-dock-slot`, `<id>-workflow`.
- **Next free ui-components version is now 2.407.0**, not 2.406.0.
- **Names from the token:** when the composite or a call hook shows the local participant's name from identity, read
  `displayName` first, then `given_name`/`family_name` — the gateway's `SKIP_AUTH` bypass reads only the latter and
  aws-agentcore's BFF tokens carry `displayName`.
