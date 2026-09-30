# Agent-created document in a DM — live check (2026-09-29)

Stack: platform-api `348f95d` (the agent-document change) in the pod, gateway on realtime-modules 0.98.3, frontend
on ui-components 2.407.7. dave, in Agent mode in `/social/chat/dm/dev-eve`, sends `/agent Blank page title it pizza oven`;
eve has the same DM open. Both gateway sockets recorded with CDP (`scripts/dev/agent-doc-dm-check.mjs`), frames in
`run*-frames.json`.

## Verdict

Holds after two fixes. One card, one `message` frame per person, then one `messageUpdated` that turns the run card into
the conversation's document card ("pizza oven · Created by Dave Williams · Open"); no second message, no chip. The page
is in the DM's Documents tab and both dave and eve open it in the editor.

## Runs

| Run | What happened | Result |
|---|---|---|
| 1 | The planner made the right plan (one `kind: document` step → draft agent + `document:create`), but the draft step failed in 5 s with `agent step error: fetch failed`: the `agentcore-middleware` Tilt resource (devbox on `:14030`, aws-agentcore) was down. | The card said so honestly: Failed, the error, Retry / Open run (`run1-05`). Not a code defect; restarted the resource (`tilt trigger agentcore-middleware`). |
| 2 | Run completed. Frames per person: 1 `message` (the run card, `kind: agent-run`), 1 `messageUpdated` 13 s later (same id, `kind: document`, `documentId`, `title: pizza oven`, `createdBy: Dave Williams`, `run: { runId, summary }`). | **Two defects** (below): dave's DM lost its name ("Conversation", faceless rail row), and the card read "(edited)" (`run2-05`, `run2-06`). Documents tab 1, both open the page (`run2-07-*`). |
| 3 | After the fixes. Same frames (1 `message` + 1 `messageUpdated` each, 9.5 s apart). | Matches: header "Eve Thompson" on dave's side, "Dave Williams" on eve's, no "(edited)", Documents tab lists the page, both index rows `peers: [dev-dave, dev-eve]` (`run3-*`). |

Between the send and the promotion the card advances Received → Planning → Running → Done (`run3-02`) by polling
the run over HTTP (`useAgentRunStatus`); the only chat frame the run adds is the one `messageUpdated`.

## Defects fixed

1. **A DM edit rewrote the sender's conversation row to "a conversation with nobody".** The gateway's
   `onMessageChanged` hook (`src/server.ts`) indexed a changed DM message with `members = [sender]` (DM recipients were
   deliberately `[]`), and `DdbConversationsStore.recordMessage` writes `peers = members` — so dave's row became
   `peers: ["dev-dave"]`, the rail row lost Eve, and the DM header read "Conversation" until his next plain message.
   Any edit in a DM did this; the promoted run card (edited as its author, dave) made it visible. Fix: a changed
   message is indexed for the DM's members read off its name, like the send path
   (`src/realtime-fanout/chat/adapters/conversationIndexMembers.ts`, test
   `test/realtime-fanout/chat/conversation-index-members.test.js`). It also moves eve's preview now.
2. **"(edited)" on the promoted card.** platform-api promotes the card with an author `edit` (the chat service lets only
   the author edit), which stamps `editedAt`. `toChatMessage` (`frontend/src/hooks/useChat.ts`) no longer carries
   `editedAt` for a run card promoted to its document (`kind: 'document'` + `run.runId`); a person's own edit still
   shows. Test in `useChatMetadata.test.ts`.

## Not closed

- **The run summary is not rendered (ui-components).** The promoted metadata carries `run: { runId, pipelineId,
  summary: "“Blank page title it pizza oven” · Created by the agent for Dave Williams & Eve Thompson" }`, but
  `ChatPanel`'s `documentRefFromMetadata` / `DocumentActivityCard` (ChatPanel.tsx:500–512, 2129) read only
  `documentId`, `title`, `icon`, `createdBy`. So once the card is a document card there is no "Open run" on it and the
  lab is reachable only from the run list. Needs a run footer on `DocumentActivityCard` in the library.
- **The client rail preview lags the index.** After the promotion the index says "Dave Williams created pizza oven",
  but an open rail keeps "/agent Blank page…" until its next 20 s poll: the client updates previews from `message`
  frames, not `messageUpdated`. Cosmetic; left as is.

# Old runs repaired, Files + Documents merged — live check (2026-09-29, evening)

Stack: platform-api `4e4434a` + `eda8f26`, ui-components `f0db6c41` (2.407.38), realtime-examples `8fc8d48a` +
`f8b63f06`, frontend on :15174. Report: alice's `/agent Blank page title it pizza oven` card in
`/social/chat/dm/dev-grace` (2026-09-28 21:50) said "Done · 2 steps" with nothing to open, and the page was in neither
the Files nor the Documents tab.

## What was actually wrong

The run never made a page. Loop `4c6e9dd1-83e5-4fe0-b7d7-6704a8e04cfa` (executor `321ec3b6-624b-4923-95af-451dc7c155ba`)
predates `document:create`: its planned `kind: document` step ran as an ordinary devbox agent, which listed an empty
`/mnt/workspace` four times and said DONE. `crdt-documents` had no page by alice, by that run, or for that DM. The
"pizza oven" pages that did exist were dave ↔ eve's from the earlier checks (`537422d4…`, `b7102712…`), both already
attached.

## The repair

One function puts a run's page into its conversation — platform-api `src/loop/conversationDocument.ts`
`putRunDocumentInConversation`: the row gets `channel` = the run's chat channel and every member as an editor (only
when it has no other channel; existing editors kept; `updatedAt` untouched), then `announceRunDocument` turns the run
card into the document card. Called from:

- create time — `document:create` (`documentCreateStepHandler.ts`, the row already written, so only the card step);
- read time — a `chat-agent-loop` status read that resolves `completed` (`routes/index.ts` getStoredRun →
  `runDocumentRepair.ts` `scheduleRunDocumentRepair`, in the background, once per run per process);
- backfill — `POST /api/admin/agent-documents/repair?apply=1` (admin token), wrapped by
  `node scripts/dev/repair-agent-documents.mjs [--apply] [--run <loop id>]`.

A devbox-era document step that never made its page gets it now: the step's title (`documentStepTitle`), no body — the
same page `document:create` makes today when the draft is not a page — a UUID derived from executor + step so a second
pass finds it, and "Created when the run was repaired" on the card's run line. Idempotent: an attached row is not
written, a card that already is the page's is not edited, another page's card is never repointed, and a repair never
posts a card it cannot find. Tests: `src/loop/__tests__/runDocumentRepair.test.ts` (9),
`src/documents/__tests__/runDocumentCard.test.ts` (+1).

## Backfill

33 loop rows scanned, 7 with a document step: 5 repaired (page created, card promoted), 2 already attached (dave ↔ eve).
Second pass: all 7 `already` / `already`, no writes.

| Loop | Conversation | Page |
|---|---|---|
| `4c6e9dd1…` | `chat:dm:dev-alice:dev-grace` | `54b89120-0f1e-514f-a0a0-854d851d820e` "pizza oven" |
| `5e62a1ef…` | `general` | `a64e9cc9-ff0a-5470-a4ad-ddc7a6afdf22` "Report findings to Frank" |
| `64c61dae…` | `general` | `94ab8fdd-bf1f-5e10-92b1-f0d23a1c4afe` "Report intermittent failures and causes" |
| `e18e28ed…` | `general` | `65c56cf2-1e99-5c0e-a703-4cd366beaa06` "Analyze and report root causes" |
| `fc0acd8d…` | `general` | `1a8bfce4-c3b6-56da-9edf-2717b3fb82a2` "Summarize gateway changes" |

The four `#general` pages are title-only: their devbox agents' text was never a page draft.

## Live

- alice's old card is now "📄 pizza oven · Created by Alice Chen · Open" (`repair/01`); message `mum0rs1crn3n7hvoxzo`
  kept its id, the DM kept its name.
- The conversation has one **Documents** tab (badge 2), listing pizza oven and the whiteboard with their glyphs, newest
  change first (`repair/02`). `?tab=files` selects it (`dm-thread-tab-documents` aria-selected, no files tab;
  `repair/09`).
- grace sees the card and Open lands on the page in the editor (`?doc=54b89120…`, "pizza oven", no denial; `repair/03`,
  `repair/04`).
- Fresh run `/agent Blank page title it pizza oven 2` (loop `6d9d3e5f-23c5-453e-b4d2-aa15d022bf2e`, page
  `c1ceb4e7-aa06-4707-9141-6e831feb39b9`): one `message` per person (`munht5bb9oy56ryolie`, `agent-run`), one
  `messageUpdated` 13.7 s later with the same id turning it into the document card; both sides show it; the Documents
  tab lists it first (`repair/06`–`08`, frames in `repair/run-frames.json`).

## Checks

`chat-call-shelf` 7/7. `type-audit.mjs` 17 paths × 2 viewports × 2 themes: V1–V5 0 (a first run had one V3 on a
transient "Couldn't reach the recordings" banner; the rerun was clean). platform-api jest (loop, documents, chat) green;
ui-components social + integrations 1659/1659 (the full suite's one failure, `packaging.test.ts`, fails on main too);
frontend `npm run typecheck` clean, chat + conversation-docs tests green.

## Not closed

- **A file in the merged list was not shown live.** Sending an attachment on this stack fails ("Unable to send. Your
  draft and attachments are saved") and no conversation has one, so the files half is covered by the ui-components
  tests only (`conversationSurface.test.tsx` "files and documents are one view").
- The document card still does not render the run line ("Created when the run was repaired", "Open run") — the
  ui-components gap noted above.
