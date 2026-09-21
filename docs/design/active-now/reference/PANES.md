# Active Now — detail panes and full view (from the three-pane prototype)

Prototype: http://127.0.0.1:15199/active-now-three-pane-details-preview.html
(also archived at realtime-examples/docs/design/active-now/reference/). Screenshots in
`scratchpad/target/pane-*.jpg` and `full-view-with-pane.jpg`. The failed-run prototype
(`active-now-failed-run-preview.html`, "Preview" select → "Run failing") shows the same panes
in the failed state.

## Four vertical panes (the whole Social page, left → right)
1. **Sidebar** (Social rail: Chat header, search, Activity/Mentions, ACTIVE NOW avatars, TEAMS, DIRECT MESSAGES, CHANNELS) — fixed ~260px, always present in split AND full view.
2. **Chat** (conversation header with tabs Chat/Files/Documents/Pinned/Calls, message list, reference chip, composer) — flexible; in the prototype ~375px when all four panes are open, ~510px when the details pane is closed. Hidden entirely in full view ("Show chat" restores it).
3. **Graph view** (activity header spanning panes 3+4, time strip, canvas with effort frames, zoom/fit, legend, footer) — flexible, takes the remaining width; minimum usable width ~480px.
4. **Detailed node view** (per-kind pane, ~340px fixed) — opens when a node is selected, closes with its X or Escape; persists across the split/full toggle. When it opens the graph pane shrinks and the canvas re-fits once.
Width math at 1506px: 260 sidebar + 375 chat + 530 graph + 340 details. At 1440px the chat pane is the first to give; below ~1180px the details pane overlays the canvas instead of taking a column (this is the ONLY case where overlay is right).

## Layout rules
- Clicking any node opens a **details pane as a third column** inside the activity pane:
  ~340px wide, full height of the activity pane, right of the canvas, below the activity
  header ("Connor's activity / Working now · Sharing with you" + expand/pop-out/close stays
  spanning the whole activity pane). The chat column shrinks; the time strip stays above the
  canvas only. This REPLACES the earlier "overlay" instruction: in split mode the pane is a
  column too, and the canvas re-fits once when the pane opens/closes (not on every update).
- Pane chrome: title (node title), subtitle line ("<kind label> · Shared with you", or
  "Presentation agent · Running"), close X at top-right. Body scrolls. Sticky footer button
  **"Reference in chat"** (full width, outlined) on every pane — it adds a reference chip to
  the composer for the originating conversation and never sends.
- Every pane starts with a **status banner** (light indigo/green tinted card, dot + bold
  line + secondary line).
- **Full view**: the expand icon toggles to a "Show chat" icon (tooltip "Show chat"); peer
  chat column is hidden, the Social rail (Chat / Active Now / Teams / DMs / Channels) stays,
  the details pane persists, canvas is wider, timeline ticks respread. Pop-out opens the
  standalone route and close returns to the originating conversation.

## Panes by node kind
1. **Artifact / presentation** ("Sprint review", subtitle "Presentation · Shared with you")
   - Banner: "Generating v3" / "v2 is available to review while the agent works".
     Failed: "v3 failed" / "v2 is still available · inspect run" (red-tinted).
   - Section label REVISIONS: segmented control `v1 | v2 | v3 · Generating` (pending tab
     disabled/label only; failed → no pending tab). Selecting v2 must not jump to v3.
   - Slide preview card (deck thumbnail of the selected revision, "SPRINT REVIEW · V2" eyebrow,
     slide title, chart, page "04 / 12").
   - Slide navigator row: ‹ "Slide 4 of 12" › and a select "4. Release readiness".
   - Button "Open larger preview".
   - Section SOURCES USED: rows with icon, title, meta and ↗ open arrow
     ("Planning sync transcript — Meeting · 08:30–09:00", "Release plan — Project document · Revision 6").
2. **Meeting / transcript** ("Planning sync", "Meeting transcript · Shared with you")
   - Banner: "Transcript ready" / "Planning sync · 08:30–09:00 · 2 speakers".
   - Tabs **Transcript | Ask**. Transcript: list of `time  Speaker` + text rows (08:42 Connor …, 08:47 Frank …).
   - Ask: label "Ask this transcript", input placeholder "Anything for me?" + primary "Ask"
     button; answer card with text, citation chips "08:42 in transcript" and "Sprint review ↗",
     small footnote ("Sample answer for this preview." in the prototype — production shows
     the real grounded answer or an honest "Ask is unavailable" state).
3. **Document input** ("Project documents", "Shared with you")
   - Banner: "Project documents" / "Shared work context". Body paragraph: "Release plan ·
     Revision 6. Used with the meeting transcript to create the sprint review presentation."
4. **Agent run** ("Generate Sprint review", "Presentation agent · Running")
   - Banner: "Presentation agent running" / "Creating the next revision of Sprint review".
     Failed: "Presentation agent failed" / "<error summary>" red-tinted, plus "Inspect run".
   - Section INPUTS: chips "Planning sync transcript", "Release plan · rev 6".
   - Section TOOLS IN THIS RUN: chips Slides, Charts, Files.
   - Button "Inspect available v2".
5. **Task / work item** ("WORK-144", "Shared with you")
   - Banner: "WORK-144" / "Shared work context". Body: "Gateway · WORK-144 feeds the shared cloud terminal for coverage checks."
6. **Cloud terminal** ("Cloud terminal", "Cloud project · Shared with you")
   - Banner: "Tests running in cloud terminal" / "Session started 09:15 · Shared with you".
   - Section WORK ITEM: card "WORK-144 — Gateway · Coverage checks" with ↗.
   - Note text: "This preview shows the session's work context. Terminal output depends on an
     authorized observation capability." (Production: show the observe/control capability
     buttons only when the viewer holds them.)
7. **Edge** selection keeps the existing relationship inspector.

## Data the host must supply per pane (additive on WorkActivityNodeDetail)
- `banner: { tone: 'info'|'success'|'error'; title; description }`
- `subtitle` (kind label · sharing state), `sections`: inputs[], tools[], sources[] (id,title,meta,selection), workItem, description
- transcript: `segments[]` (at, speaker, text, anchorId) and `ask?: { enabled; onAsk(question) → answer with citations }` callback owned by host
- artifact: revisions with `slides[]` (id, index, title, preview) and the pending attempt with `status` and `message`; `onOpenPreview(revisionId, anchorId)`
