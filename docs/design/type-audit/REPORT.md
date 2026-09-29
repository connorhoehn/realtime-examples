# Type & control audit

Generated 2026-09-29T12:06:45.273Z against http://localhost:15174 as `alice` — 1280x720, 1640x960 × light, dark.
Re-run: `node scripts/dev/type-audit.mjs` (from the repo root; Playwright from e2e/).

## Summary

| rule | open | accepted |
|---|---|---|
| V1 | 0 | 0 |
| V2 | 0 | 0 |
| V3 | 0 | 0 |
| V4 | 0 | 0 |
| V5 | 0 | 0 |

V1 control/chrome text larger than the page title · V2 same variant+size, different padding/height · V3 off the type scale · V4 same heading role at different sizes across pages · V5 adjacent rails on different item scales.

## The type scale

Chrome (app UI):

- **10px** — micro — Badge / tab count pill (text-[10px])
- **11px** — caps label — RAIL_GROUP_LABEL, section labels
- **12px** — text-xs — RAIL_ITEM_COUNT, RAIL_CAPTION, Button sm, Tabs sm
- **13px** — RAIL_ITEM_TEXT — rail items, crumbs, dense UI text
- **14px** — text-sm — body UI, Button md/lg, Tabs md
- **16px** — text-base
- **18px** — text-lg — ScopeHeader md title
- **20px** — text-xl — PageHeader md title, ScopeHeader lg title
- **24px** — text-2xl
- **28px** — PageHeader lg (directory) title
- **30px** — text-3xl
- **36px** — text-4xl
- **48px** — text-5xl

Content (document canvas, slides, markdown — `.ProseMirror,[contenteditable="true"],.doc-page,[data-testid*="slide-canvas"],[data-slide],[data-testid*="slide-thumb"],[data-testid*="slide-stage"],.markdown-body,[data-content-region]`):

12px caption · 13px dense content · 14px small content · 15px slide/body small · 16px content body (.doc-page 16px) · 17px paper body (17px) · 18px h3 (18px) · 20px text-xl · 22px h2 (22px) · 24px text-2xl · 28px display · 30px text-3xl · 32px slide heading · 36px text-4xl · 40px h1 (40px) · 48px text-5xl

Sources: ui-components `src/components/shared/railType.tsx`, `src/styles.css` (no `--text-*` overrides, so Tailwind v4 default steps; `.doc-page .ProseMirror` prose sizes), `Badge.tsx`, `PageHeader.tsx`, `ScopeHeader.tsx`, `Button.tsx`, `Tabs.tsx`.

## `/`

Landed on `/previews` · rendered: true · connected: true · gateway frames: 36

**Title:** "Previews" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 32 | 700,400,500 | "Chat" `div[data-testid="app-shell-content"] > div > p.text-[11px].font-bold`<br>"Created by dev-connor" `div[data-testid="document-activity-card"] > span > span.truncate.text-[11px]`<br>"Created by dev-frank" `div[data-testid="document-activity-card"] > span > span.truncate.text-[11px]` |
| 12px | chrome | 60 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 20 | 600 | "audit-nfr150-1790211519135" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]`<br>"audit-p28b-1790215331" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]`<br>"audit-loop30-risks" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]` |
| 14px | chrome | 52 | 600,500,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Previews" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `primary/sm` ×1: height 26px, padding 0/12/0/12, font 14px — "Send"
- `~filled+bordered/box/14px/500` ×1: height 34px, padding 6/12/6/12, font 14px — "Freeform"

**Violations:** 0 open, 0 accepted


## `/social/chat/c/general`

Landed on `/social/chat/c/general?as=alice` · rendered: true · connected: true · gateway frames: 139

**Title:** "#general" — 20px/600 (`h2[data-testid="dm-thread-header-name"]`, by largest heading)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 20 | 600,400 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"54" `div > div[role=tablist] > button[role=tab] > span.ml-1.inline-flex`<br>"10" `div > div[role=tablist] > button[role=tab] > span.ml-1.inline-flex` |
| 11px | chrome | 120 | 600,400,500 | "Active now" `button[data-testid="rail-section-header-toggle"] > span.min-w-0.flex-1`<br>"Teams" `button[data-testid="team-tree-heading-toggle"] > span.min-w-0.flex-1`<br>"Direct messages" `button[data-testid="conversation-section-toggle"] > span.min-w-0.flex-1` |
| 12px | chrome | 126 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 68 | 500,600 | "Activity" `button[data-testid="dm-rail-shelf-activity"] > span.min-w-0.flex-1`<br>"Mentions" `button[data-testid="dm-rail-shelf-mentions"] > span.min-w-0.flex-1`<br>"Bob Martinez" `button[data-testid="conversation-row"] > span > span > span.min-w-0.flex-1` |
| 14px | chrome | 64 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "#general" `h2[data-testid="dm-thread-header-name"]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `~filled+bordered/box/11px/500` ×7: height 25.7px, padding 4/8/4/8, font 11px — "Open", "Open", "Open", "Open", "Open"
- `~filled/box/12px/600` ×1: height 26px, padding 4/10/4/10, font 12px — "Send"
- `~filled/pill/12px/600` ×1: height 20px, padding 2/8/2/8, font 12px — "Chat"

**Violations:** 0 open, 0 accepted


## `/social/chat/dm/dev-hank`

Landed on `/social/chat/dm/dev-hank?as=alice` · rendered: true · connected: true · gateway frames: 50

**Title:** "Hank Anderson" — 20px/600 (`h2[data-testid="dm-thread-header-name"]`, by largest heading)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 12 | 600 | "1" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"Updated" `span[data-testid="agent-run-card-phase"]` |
| 11px | chrome | 82 | 600,400,500 | "Active now" `button[data-testid="rail-section-header-toggle"] > span.min-w-0.flex-1`<br>"Teams" `button[data-testid="team-tree-heading-toggle"] > span.min-w-0.flex-1`<br>"Direct messages" `button[data-testid="conversation-section-toggle"] > span.min-w-0.flex-1` |
| 12px | chrome | 114 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 50 | 500,600 | "Activity" `button[data-testid="dm-rail-shelf-activity"] > span.min-w-0.flex-1`<br>"Mentions" `button[data-testid="dm-rail-shelf-mentions"] > span.min-w-0.flex-1`<br>"Bob Martinez" `button[data-testid="conversation-row"] > span > span > span.min-w-0.flex-1` |
| 14px | chrome | 72 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Hank Anderson" `h2[data-testid="dm-thread-header-name"]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `~filled+bordered/pill/11px/400` ×1: height 21.7px, padding 2/8/2/8, font 11px — "audit-171 reader-owned · You don’t have "
- `~filled/box/12px/600` ×1: height 26px, padding 4/10/4/10, font 12px — "Send"
- `~filled/pill/12px/600` ×1: height 20px, padding 2/8/2/8, font 12px — "Chat"

**Violations:** 0 open, 0 accepted


## `/social/calls`

Landed on `/social/calls?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Calls" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 48 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"Outgoing" `tr[data-testid="call-row-call-1790661254196-fyszgj"] > td > span.inline-flex.items-center`<br>"Incoming" `tr[data-testid="call-row-call-1790652478780-x2pbp1"] > td > span.inline-flex.items-center` |
| 11px | chrome | 20 | 600 | "With" `table[data-testid="calls-table"] > thead > tr > th.text-left.px-4`<br>"Type" `table[data-testid="calls-table"] > thead > tr > th.text-left.px-4`<br>"When" `table[data-testid="calls-table"] > thead > tr > th.text-left.px-4` |
| 12px | chrome | 94 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 14px | chrome | 132 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Calls" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×17: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out", "Refresh", "Call back"
- `~filled+bordered/box/12px/500` ×2: height 26px, padding 4/10/4/10, font 12px — "Ring me", "All"

**Violations:** 0 open, 0 accepted


## `/social/contacts`

Landed on `/social/contacts?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Contacts" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 40 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"Offline" `tr[data-testid="contact-dev-bob"] > td > span.inline-flex.items-center` |
| 11px | chrome | 12 | 600 | "Person" `table[data-testid="contacts-table"] > thead > tr > th.text-left.px-4`<br>"Status" `table[data-testid="contacts-table"] > thead > tr > th.text-left.px-4`<br>"Calls" `table[data-testid="contacts-table"] > thead > tr > th.text-left.px-4` |
| 12px | chrome | 176 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 14px | chrome | 80 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Contacts" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×35: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out", "Follow", "Message"

**Violations:** 0 open, 0 accepted


## `/social/recordings`

Landed on `/social/recordings?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Past Calls" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 18 | 600,500 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"45s" `div[data-testid="recording-row"] > div > span.absolute.bottom-1` |
| 11px | chrome | 4 | 600 | "Composed" `span[data-testid="recording-compose-status"]` |
| 12px | chrome | 50 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 14px | chrome | 62 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Past Calls" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×4: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out", "Change"
- `secondary/sm` ×1: height 26px, padding 0/10/0/10, font 12px — "Copy share link"

**Violations:** 0 open, 0 accepted


## `/documents`

Landed on `/documents?as=alice` · rendered: true · connected: true · gateway frames: 36

**Title:** "All documents" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 36 | 600,500 | "Workspace" `nav[data-testid="documents-surface-nav"] > div > span.truncate.text-[11px]`<br>"Work" `div > section > button > span.flex-1.truncate`<br>"Social" `div > section > button > span.flex-1.truncate` |
| 12px | chrome | 96 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 128 | 500 | "Documents" `div > a > span > span.truncate.text-[13px]`<br>"Inbox" `div > a > span > span.truncate.text-[13px]`<br>"Pipelines" `div > a > span > span.truncate.text-[13px]` |
| 14px | chrome | 108 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 42 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base`<br>"Composer verify deck" `li[data-testid="document-result-row"] > div[role=link] > span > span.truncate.text-base`<br>"Composer verify page" `li[data-testid="document-result-row"] > div[role=link] > span > span.truncate.text-base` |
| 20px | chrome | 4 | 600 | "All documents" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `menu:link/bare/box` ×1: height 18px, padding 2/4/2/4, font 14px — "Last changed"
- `~filled+bordered/box/14px/500` ×2: height 36px, padding 0/14/0/14, font 14px — "Upload", "Add"
- `~filled/box/12px/600` ×1: height 24px, padding 4/10/4/10, font 12px — "Send"

**Violations:** 0 open, 0 accepted


## `/documents/910e232e-0a60-4c69-ad41-bee1181fccac?type=page`

Landed on `/documents/910e232e-0a60-4c69-ad41-bee1181fccac?type=page&as=alice` · rendered: true · connected: true · gateway frames: 86

**Title:** "Composer verify page" — 20px/700 (`button[data-testid="editor-shell-title"]`, by largest *-title (no heading role))

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 30 | 600,400 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"1" `span[data-testid="document-ruler-label"]`<br>"2" `span[data-testid="document-ruler-label"]` |
| 11px | chrome | 40 | 600,500,400 | "Workspace" `nav[data-testid="documents-surface-nav"] > div > span.truncate.text-[11px]`<br>"Work" `div > section > button > span.flex-1.truncate`<br>"Social" `div > section > button > span.flex-1.truncate` |
| 12px | chrome | 92 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Start call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 144 | 500,400 | "Documents" `div > a > span > span.truncate.text-[13px]`<br>"Inbox" `div > a > span > span.truncate.text-[13px]`<br>"Pipelines" `div > a > span > span.truncate.text-[13px]` |
| 14px | chrome | 66 | 500,600,700,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 700 | "Composer verify page" `button[data-testid="editor-shell-title"]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Start call", "Transcribe", "Sign Out"
- `~filled/box/12px/600` ×1: height 24px, padding 4/10/4/10, font 12px — "Send"
- `~filled/pill/12px/600` ×1: height 20px, padding 2/8/2/8, font 12px — "Chat"

**Violations:** 0 open, 0 accepted


## `/documents/beeca980-0155-4fdf-99ec-618dbf26c337?as=frank`

Landed on `/documents/beeca980-0155-4fdf-99ec-618dbf26c337?as=frank` · rendered: true · connected: true · gateway frames: 58

**Title:** "audit-e2e-1790150600" — 20px/700 (`button[data-testid="editor-shell-title"]`, by largest *-title (no heading role))

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 12 | 600,400 | "99+" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"3 / 40" `div[data-testid="presentation-editor-slide-meter"] > span.truncate.text-text-tertiary`<br>"Generated" `span[data-testid="presentation-editor-slide-generated-sources"]` |
| 11px | chrome | 88 | 600,500,400,700 | "Workspace" `nav[data-testid="documents-surface-nav"] > div > span.truncate.text-[11px]`<br>"Work" `div > section > button > span.flex-1.truncate`<br>"Social" `div > section > button > span.flex-1.truncate` |
| 12px | chrome | 164 | 600,400,500,700 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Start call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 168 | 500,400 | "Documents" `div > a > span > span.truncate.text-[13px]`<br>"Inbox" `div > a > span > span.truncate.text-[13px]`<br>"Pipelines" `div > a > span > span.truncate.text-[13px]` |
| 14px | chrome | 40 | 500,600 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 700 | "audit-e2e-1790150600" `button[data-testid="editor-shell-title"]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×4: height 26px, padding 0/10/0/10, font 12px — "Start call", "Transcribe", "Sign Out", "Add slide"
- `menu:default/bare/box` ×4: height 26px, padding 0/8/0/8, font 16px — "Layout Title", "Insert", "Theme Engineering", "Agent"
- `primary/sm` ×2: height 26px, padding 0/10/0/10, font 12px — "Save as v10", "New slide"
- `secondary/sm` ×2: height 26px, padding 0/10/0/10, font 12px — "Download .pptx", "Present"
- `~bordered/box/12px/500` ×1: height 26px, padding 4/10/4/10, font 12px — "This slide (1)"
- `~filled/box/12px/600` ×1: height 24px, padding 4/10/4/10, font 12px — "Run agent"

**Violations:** 0 open, 0 accepted


## `/pipelines`

Landed on `/pipelines?as=alice` · rendered: true · connected: true · gateway frames: 37

**Title:** "Pipelines" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 10 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"8" `span[data-testid="pipelines-list-groups-group-count-documents"]`<br>"5" `span[data-testid="pipelines-list-groups-group-count-conversations"]` |
| 11px | chrome | 8 | 600,400 | "13" `span[data-testid="pipelines-list-count"]`<br>"All pipelines" `li[data-testid="pipelines-composer-references-item"] > span.min-w-0.truncate` |
| 12px | chrome | 100 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 14px | chrome | 88 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Pipelines" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `secondary/md` ×3: height 36px, padding 0/16/0/16, font 14px — "Templates", "Start from blank", "Filter"
- `~filled/box/12px/600` ×1: height 24px, padding 4/10/4/10, font 12px — "Create draft"
- `~filled/pill/12px/600` ×1: height 20px, padding 2/8/2/8, font 12px — "Agent"

**Violations:** 0 open, 0 accepted


## `/media`

Landed on `/media?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Media" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 4 | 600 | "One per burst" `button[data-testid="media-all-frames"]` |
| 12px | chrome | 24 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 4 | 400 | "Run the walker against a drive" `div[data-testid="empty-state"] > div.text-center.max-w-[340px]` |
| 14px | chrome | 28 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 18px | chrome | 4 | 600 | "Nothing catalogued yet" `div[data-testid="empty-state"] > div.text-lg.font-semibold` |
| 20px | chrome | 4 | 600 | "Media" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `secondary/sm` ×1: height 26px, padding 0/10/0/10, font 12px — "Refresh"
- `~filled+bordered/pill/11px/600` ×1: height 22.5px, padding 2/10/2/10, font 11px — "One per burst"

**Violations:** 0 open, 0 accepted


## `/previews`

Landed on `/previews?as=alice` · rendered: true · connected: true · gateway frames: 37

**Title:** "Previews" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 32 | 700,400,500 | "Chat" `div[data-testid="app-shell-content"] > div > p.text-[11px].font-bold`<br>"Created by dev-connor" `div[data-testid="document-activity-card"] > span > span.truncate.text-[11px]`<br>"Created by dev-frank" `div[data-testid="document-activity-card"] > span > span.truncate.text-[11px]` |
| 12px | chrome | 60 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 20 | 600 | "audit-nfr150-1790211519135" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]`<br>"audit-p28b-1790215331" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]`<br>"audit-loop30-risks" `div[data-testid="document-activity-card"] > span > span.truncate.text-[13px]` |
| 14px | chrome | 52 | 600,500,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Previews" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `primary/sm` ×1: height 26px, padding 0/12/0/12, font 14px — "Send"
- `~filled+bordered/box/14px/500` ×1: height 34px, padding 6/12/6/12, font 14px — "Freeform"

**Violations:** 0 open, 0 accepted


## `/social/chat`

Landed on `/social/chat?as=alice` · rendered: true · connected: true · gateway frames: 36

**Title:** "Activity" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 8 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 166 | 600,400 | "Active now" `button[data-testid="rail-section-header-toggle"] > span.min-w-0.flex-1`<br>"Teams" `button[data-testid="team-tree-heading-toggle"] > span.min-w-0.flex-1`<br>"Direct messages" `button[data-testid="conversation-section-toggle"] > span.min-w-0.flex-1` |
| 12px | chrome | 62 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 100 | 600,500 | "Activity" `button[data-testid="dm-rail-shelf-activity"] > span.min-w-0.flex-1`<br>"Mentions" `button[data-testid="dm-rail-shelf-mentions"] > span.min-w-0.flex-1`<br>"Bob Martinez" `button[data-testid="conversation-row"] > span > span > span.min-w-0.flex-1` |
| 14px | chrome | 44 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 20px | chrome | 4 | 600 | "Activity" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×4: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out", "Refresh"

**Violations:** 0 open, 0 accepted


## `/social/profile`

Landed on `/social/profile?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Profile" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 8 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 8 | 600 | "Public" `div > div > div > span.inline-flex.items-center`<br>"No DM recording" `span[data-testid="profile-record-calls-state"]` |
| 12px | chrome | 20 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 4 | 400 | "When someone follows you, they" `div[data-testid="social-graph-empty-followers"] > div.text-center.max-w-[340px]` |
| 14px | chrome | 60 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 8 | 600,400 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base`<br>"Local demo profile" `div > div > div > p.m-0.line-clamp-3` |
| 18px | chrome | 4 | 600 | "No followers yet" `div[data-testid="social-graph-empty-followers"] > div.text-lg.font-semibold` |
| 20px | chrome | 8 | 600 | "Profile" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`<br>"Alice Chen" `div > div > div > span.text-xl.font-semibold` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `secondary/sm` ×1: height 26px, padding 0/10/0/10, font 12px — "Edit profile"

**Violations:** 0 open, 0 accepted


## `/documents/inbox`

Landed on `/documents/inbox?as=alice` · rendered: true · connected: true · gateway frames: 37

**Title:** "Inbox" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 16 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex`<br>"0" `section[data-testid="inbox-decisions"] > div > span.inline-flex.items-center` |
| 11px | chrome | 40 | 600,500,700 | "Workspace" `nav[data-testid="documents-surface-nav"] > div > span.truncate.text-[11px]`<br>"Work" `div > section > button > span.flex-1.truncate`<br>"Social" `div > section > button > span.flex-1.truncate` |
| 12px | chrome | 108 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 152 | 500,600,400 | "Documents" `div > a > span > span.truncate.text-[13px]`<br>"Inbox" `div > a > span > span.truncate.text-[13px]`<br>"Pipelines" `div > a > span > span.truncate.text-[13px]` |
| 14px | chrome | 36 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 8 | 600,400 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base`<br>"Showing All (0)" `div[data-testid="inbox-lane-live"] > div[role=status]` |
| 20px | chrome | 4 | 600 | "Inbox" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `secondary/sm` ×1: height 26px, padding 0/10/0/10, font 12px — "Refresh"
- `~filled+bordered/box/12px/500` ×1: height 26px, padding 4/10/4/10, font 12px — "All (0)"

**Violations:** 0 open, 0 accepted


## `/pipelines/runs`

Landed on `/pipelines/runs?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Runs" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 8 | 600 | "Status" `button[data-testid="runs-status-chip-dropdown"] > span.text-[11px].font-semibold`<br>"Trigger" `button[data-testid="runs-trigger-chip-dropdown"] > span.text-[11px].font-semibold` |
| 12px | chrome | 44 | 600,400,500 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 4 | 400 | "Run a pipeline to see executio" `div[data-testid="empty-state"] > div.text-center.max-w-[340px]` |
| 14px | chrome | 36 | 500,600,400 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 18px | chrome | 4 | 600 | "No runs yet" `div[data-testid="empty-state"] > div.text-lg.font-semibold` |
| 20px | chrome | 4 | 600 | "Runs" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"
- `secondary/sm` ×2: height 26px, padding 0/10/0/10, font 12px — "Status All ▾", "Trigger All ▾"
- `~filled+bordered/box/12px/500` ×1: height 26px, padding 4/10/4/10, font 12px — "Last 7d"

**Violations:** 0 open, 0 accepted


## `/pipelines/approvals`

Landed on `/pipelines/approvals?as=alice` · rendered: true · connected: true · gateway frames: 35

**Title:** "Pending approvals" — 20px/600 (`div > div > div > h1.font-semibold.text-[var(--color-text-primary)]`, by h1)

**Font sizes in use** (all combos):

| size | where | count | weights | samples |
|---|---|---|---|---|
| 10px | chrome | 4 | 600 | "3" `a[data-testid="topnav-link-/social/chat"] > span.ml-1.inline-flex` |
| 11px | chrome | 4 | 600 | "0" `span[data-testid="pending-count"]` |
| 12px | chrome | 16 | 600,400 | "Connected" `span[data-testid="connected-indicator"] > span.text-success-fg.font-semibold`<br>"Call" `button[data-testid="start-call-button"] > span > span`<br>"Transcribe" `button[data-testid="transcribe-button"] > span > span` |
| 13px | chrome | 4 | 400 | "When a pipeline reaches an app" `div[data-testid="approvals-empty"] > div.text-center.max-w-[340px]` |
| 14px | chrome | 32 | 500,600 | "Previews" `a[data-testid="topnav-link-/previews"] > span`<br>"Social" `a[data-testid="topnav-link-/social/chat"] > span`<br>"Documents" `a[data-testid="topnav-link-/documents"] > span` |
| 16px | chrome | 4 | 600 | "WebSocket Gateway" `div[data-testid="app-shell-header"] > span.shrink-0.text-base` |
| 18px | chrome | 4 | 600 | "No pending approvals" `div[data-testid="approvals-empty"] > div.text-lg.font-semibold` |
| 20px | chrome | 4 | 600 | "Pending approvals" `div > div > div > h1.font-semibold.text-[var(--color-text-primary)]` |

**Button groups** (1640x960 light):

- `ghost/sm` ×3: height 26px, padding 0/10/0/10, font 12px — "Call", "Transcribe", "Sign Out"

**Violations:** 0 open, 0 accepted

