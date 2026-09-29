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
