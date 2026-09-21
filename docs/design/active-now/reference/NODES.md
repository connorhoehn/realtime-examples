# Active Now — node card spec (from the Codex prototype, zoomed)

Captures: `scratchpad/target/nodes-complete-zoom.png` (run complete) and `nodes-failed-zoom.png`
(run failing), 1288×937 for a 660×480 region → ~1.95× the on-screen size. Nodes are ~200px wide
on screen.

## Card anatomy (every kind)
- Rounded 8px card, 1px border, white surface, subtle shadow. A **2–3px coloured left accent bar**
  spans the full card height; colour = kind/status: meeting = rose, document/transcript = indigo-blue,
  project documents = teal, task = teal-green, agent run = indigo (running) / **red border all round**
  when failed, artifact = **green** when a ready revision exists, terminal = **blue border all round**
  when actively running (the "current" emphasis).
- **Header row** (light grey band, bottom hairline): 20px kind icon in a small tinted square
  (meeting ◉, transcript/document ▤, agent 🤖 avatar, artifact ▣, task ☑, terminal ⌘), bold title
  (truncate with …), and a **status dot** at the right (grey idle, blue running, green completed,
  red error).
- **Body** lines, 12–13px secondary text, examples:
  - meeting: `08:30–09:00 · 30 min`; a row of 3 small avatar circles + `Connor, Frank +1`;
    then a hairline and a footer-ish row with a red-outlined dot + `Recorded · transcript available`.
  - transcript: `Planning sync · 08:30–09:00` + right-aligned **`Ready` badge** (pale indigo pill);
    quoted excerpt `“Review release risks before noon”`; `2 speakers · 1 action item`.
  - project documents: `Release plan · rev 6 · 09:08`.
  - agent run: `Presentation agent · 3 tools`. The **tools row sits BELOW the card, outside it**:
    small caps label `Tools` then pills `Slides` `Charts` `Files`.
  - task: `Gateway · Coverage checks`.
  - terminal: `Gateway / WORK-144`; outlined pill `Tests running`; hairline; footer
    `Cloud session · 09:15` left, `Shared` right.
  - artifact: status line `v3 generating · v2 available` (or `v3 failed · v2 available`);
    a **deck thumbnail** (eyebrow `SPRINT REVIEW · V2`, slide title `Release readiness`, accent
    underline, a tiny bar chart, footer `PRODUCT & ENGINEERING  04 / 12`), then revision chips
    `v1` `v2`(selected, tinted) `v3 generating`(link colour; absent when failed), hairline, footer
    `First draft · 09:27` left / `Shared` right. A **feedback badge** (speech-bubble button with a
    count `2`) floats at the top-right corner of the artifact card.
- **Emphasis**: earlier/input nodes are muted (grey text, lighter border, grey status dot);
  the current node (running agent, active terminal, artifact under review) gets the strong
  coloured border.
- **Connection handles**: small solid grey dots (6px) on the card edges where edges attach
  (left/right for context, top/bottom for chain). Failed run: an extra red dot on the right edge.
- **Edges**: provenance edges are thin grey orthogonal steps with rounded corners; the active
  operation edge is a dashed 2px blue step line with a white pill label `generating`; failed is a
  solid 2px lavender/purple step with pill `failed`; the WORK-144 → terminal edge is dashed blue.
- **Frames**: dashed 1px light border, 12px radius, a small dot before the title, subtitle line
  beneath, chips `Sources` / `Focus` top-right.

## Not in the prototype (remove from the live render)
- No `Ready` badge on meetings/documents/tasks; only the transcript shows `Ready`.
- No `Updated 16:47 · Shared` footer on every node; footers only on terminal and artifact.
- No `Preview unavailable` placeholder text inside cards — the artifact shows its real thumbnail;
  a document card shows nothing where the prototype shows nothing.
