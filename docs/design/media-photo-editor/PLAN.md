# Media photo editor — shared plan (2026-09-24)

Goal (user): "redesign" with the mockup
`~/.codex/generated_images/01a0bcc7-6b6b-7843-9c8f-28fa8a5eba68/exec-0dfebd06-3fd8-4ca9-b8fa-b9e6a67e07ff.png`
(1604×980, dark): a photo editor over the Media catalog — top bar, before/after canvas, filmstrip, status bar
(lane **E1**), right panel Adjust / Masks / History with sliders and Discard / Keep (lane **E2**), and an
assistant composer with `/adjust` and a `#context` mask picker that proposes changes through a pipeline
(lane **E3**).

Abbreviations: **UI** = ui-components, **PA** = platform-api, **RE** = this repo (`frontend/` unless noted).
Rules: every pixel from UI composites (add the primitive to UI first); no `style={{…}}`; no GSI added to a
populated table; state lives in PA/DDB, not in a tab.

---

## 1. Route and page

- **Route:** `/media/:mediaId/edit` (`mediaId` = the catalog `fileId`, a sha256). Page:
  `frontend/src/pages/MediaPhotoEditorPage.tsx` (E1), lazy in `app/App.tsx` next to `/media`.
- **Entry:** a catalog card on `/media` links to its editor.
- **The set ("New York walk"):** the catalog rows that share the photo's folder — `dirname(relPath)` — in shot
  order, representative frames only. The back link reads `‹ <folder title>` and returns to `/media`. The
  title shows `basename(relPath)` and `"<n> of <N> suggested picks"`.
- **Chrome:** the editor is full height inside the app shell (top nav stays; the editor owns everything under
  it). The canvas stage is theme-invariant dark (`bg-video-stage`, like the call stage) because a photo is
  judged on neutral grey; the chrome (bars, panel, filmstrip) follows the app theme through tokens.

## 2. Edit data model

A photo's edit is an **ordered list of ops**. An op is the pipeline's `AdjustLayer` (RE
`types/pipeline.ts:691`, PA `ImageAdjustLayerStepHandler.ts:37`) widened with the Light / Color kinds the
panel needs, plus an optional mask:

```ts
// UI `@connorhoehn/ui-components/photo-editor` — the one definition; RE and PA mirror it.
type PhotoAdjustOp =
  | { kind: 'brightness'; value: number }   // multiplier, 1 = none   (existing)
  | { kind: 'contrast'; value: number }     // multiplier, 1 = none   (existing)
  | { kind: 'saturation'; value: number }   // multiplier, 1 = none   (existing)
  | { kind: 'hue'; degrees: number }        //                        (existing)
  | { kind: 'blur'; radiusPx: number }      //                        (existing)
  | { kind: 'exposure'; stops: number }     // -5..5, 0 = none
  | { kind: 'highlights' | 'shadows' | 'whites' | 'blacks' | 'vibrance'; amount: number } // -100..100
  | { kind: 'temperature'; kelvin: number } // 2000..12000, 5500 = none (as shot)
  | { kind: 'tint'; amount: number };       // -150..150, 0 = none
type PhotoEditOp = PhotoAdjustOp & { maskId?: string };   // maskId absent = whole photo
```

- **Identity** of an op is `kind + (maskId ?? '')`: `setOp` replaces the op with the same identity in place,
  or appends. The live preview folds the whole-photo ops into one parameter set and applies it in the fixed
  order of §5 (a kind given twice: the later op wins).
- **Slider mapping (E2):** the panel shows Lightroom-style numbers; `contrast`/`saturation` sliders
  `-100..100` map to `value = 1 + s/100`; Exposure shows `stops` (`+0.15`); Temperature shows `kelvin`.
- **Masks (E2/E3):** a mask is `{ maskId, label, kind: 'people' | 'subject' | 'sky' | 'brush', subjects? }`
  held on the photo's edit head. E1 renders whole-photo ops only; masked ops render once a mask has pixels
  (out of E1 scope — the preview shows them as "applies on save").

### Storage (PA, new table — no GSI)

`media-edits` (RE `infra/dynamodb-schemas.json`): hash `fileId` (S), range `sk` (S). A new table, so no GSI
is ever added to a populated one; every read is a key query.

| sk | item |
|---|---|
| `HEAD` | `{ fileId, currentVersion, editCount, pick: 'pick' \| 'reject' \| null, masks[], updatedAt }` |
| `v#000001`… | `{ fileId, version, parentVersion, ops: PhotoEditOp[], summary, source: 'user' \| 'assistant', runId?, renderedImageId?, createdBy, createdAt }` |

A version is immutable, written with `attribute_not_exists(sk)`; the head moves with a conditional update on
`currentVersion` (same optimistic pattern as document revisions). `editCount` = ops in the current version
(the filmstrip badge "⧉ 3").

### PA routes (under `/api/media`)

| route | does |
|---|---|
| `GET /edits/:fileId` | `{ head, versions }` (versions newest first, ≤50) |
| `POST /edits/:fileId/versions` `{ ops, parentVersion, summary, source, runId? }` | writes `v#n+1`, moves head; 409 on a stale parent |
| `PUT /edits/:fileId/pick` `{ pick }` | flag |
| `GET /edits?fileIds=a,b,…` | BatchGet of `HEAD` rows for the filmstrip (≤100) |
| `POST /edits/:fileId/render` `{ version }` | starts an `image:adjust-layer` run over the photo's `previewImageId` and writes `renderedImageId` back onto the version |

### The photo's pixels

Catalog rows keep `imageId` (≤512px thumbnail). A seeded / walked photo also gets **`previewImageId`** (≤1568px
long edge, the `/api/images` cap) — the editor loads that, falling back to `imageId`. Adding an attribute to
catalog rows touches no index.

## 3. Suggested changes (the preview state)

Nothing the user or the assistant does changes the photo until **Keep**. The hook holds two lists:

- `ops` — the kept list (the head version's ops).
- `proposed` — a draft list (`null` when there is nothing to preview). Every slider move, reset and assistant
  suggestion edits `proposed`; the canvas "Preview" side renders `proposed ?? ops`, the "Original" side renders
  no ops. The status bar reads "Previewing changes · Original preserved" and "● Not applied" while `proposed`
  is non-null.
- `proposal` meta: `{ source: 'user' | 'assistant', summary?, runId?, changedKinds[] }` — E2 shows
  "Preview · 3 suggested changes" from `changedKinds.length`; E3 fills it from the run.
- **Keep** → `POST versions` with `proposed`, `ops = proposed`, `proposed = null`, then fire `render`.
  **Discard** → `proposed = null`. Leaving the photo with a non-null `proposed` keeps it in memory for the
  session (per `mediaId`), not in DDB.
- **Undo / redo** (top bar) walk snapshots of the effective list within the session; undoing back to the kept
  list clears `proposed`. History (E2's tab) is the version list from PA.

## 4. Interfaces the lanes share

### `usePhotoEdit(mediaId)` — RE `frontend/src/hooks/usePhotoEdit.ts` (E1)

```ts
interface UsePhotoEditReturn {
  original: { fileId: string; name: string; imageUrl: string | null; width: number | null; height: number | null } | null;
  ops: PhotoEditOp[];                 // kept
  proposed: PhotoEditOp[] | null;     // suggested, not kept
  effective: PhotoEditOp[];           // proposed ?? ops — what "Preview" renders
  proposal: { source: 'user' | 'assistant'; summary?: string; runId?: string; changedKinds: string[] } | null;
  setOp(op: PhotoEditOp): void;       // replace-or-append into proposed
  removeOp(kind: PhotoEditOp['kind'], maskId?: string): void;
  propose(ops: PhotoEditOp[], meta?: { source?: 'user' | 'assistant'; summary?: string; runId?: string }): void; // E3
  keep(): Promise<void>;
  discard(): void;
  undo(): void; redo(): void; canUndo: boolean; canRedo: boolean;
  history: PhotoEditVersion[];        // PA versions, newest first
  pick: 'pick' | 'reject' | null; setPick(p: 'pick' | 'reject' | null): Promise<void>;
  masks: PhotoMask[];
  status: 'loading' | 'clean' | 'previewing' | 'saving' | 'error';
  error: string | null;
}
```

The page creates it once and passes it down: E2's panel and E3's composer take it as a prop
(`edit: UsePhotoEditReturn`), so there is one draft per photo.

### UI `@connorhoehn/ui-components/photo-editor` (new subpath, E1 creates it)

| export | lane | what |
|---|---|---|
| `PhotoAdjustOp`, `PhotoEditOp`, `PhotoMask`, `PhotoEditVersion`, `opIdentity`, `setOpIn`, `isNeutralOp` | E1 | the model |
| `PhotoEditorShell` | E1 | layout: `topBar`, `canvas`, `rightPanel` (E2 slot), `composer` (E3 slot, docked under the canvas), `filmstrip`, `statusBar` |
| `PhotoEditorTopBar` | E1 | sidebar toggle, back, title/subtitle, prev/next, Pick menu, undo/redo, layout toggle, ⋯ |
| `PhotoCompareCanvas` | E1 | Original / Preview badges, `Fit ▾ \| 100% \| Before / After` toolbar, draggable split + round handle, zoom/pan |
| `AdjustedImageCanvas` + `renderAdjustOps` | E1 | WebGL2 live preview of `PhotoAdjustOp[]` |
| `PhotoFilmstrip` | E1 | thumbnails, current outlined, `⧉ n` badge, heart on picks |
| `PhotoEditorStatusBar` | E1 | "Previewing changes · Original preserved" / "● Not applied" |
| `PhotoAdjustPanel` … | E2 | files under `src/components/photo-editor/panel/` |
| `PhotoAssistantComposer` … | E3 | files under `src/components/photo-editor/composer/` |

Each lane adds its own exports to `src/components/photo-editor/index.ts` (append-only, one line per export
block) so rebases stay trivial.

## 5. Rendering

- **Live preview:** one WebGL2 fragment pass over the photo texture with a uniform per op kind, applied in
  a fixed pipeline order (exposure → white balance → tone: contrast / highlights / shadows / whites / blacks →
  saturation / vibrance / hue → brightness); `blur` is a CSS `filter: blur()` on the canvas (exact).
  Re-renders on op change are one draw call (no re-upload). Falls back to CSS filters (brightness /
  contrast / saturate / hue-rotate — exact for the five pipeline kinds) when WebGL2 is unavailable.
- **Before / After:** both sides are the same transform (zoom/pan); the Original side is the untouched
  `<img>`, the Preview side the canvas, clipped at the split.
- **Saved result:** PA `image:adjust-layer` extended with the new kinds using the SAME per-pixel math on
  `sharp().raw()` (the formulas live in one place per repo and are tested against the shader's), writing
  `renderedImageId`.

## 6. Seed

`scripts/seed-media-photos.mjs` — 12 generated "New York walk" street scenes (SVG → JPEG via sharp, no
personal photos), uploaded through `POST /api/images` (thumb + preview), catalog rows written straight to
`media-catalog` (DDB-local) with `fileId = sha256(bytes)`, `relPath = audit-new-york-walk/L10406NN.DNG`,
idempotent (same bytes → same fileId → same row). A few get seeded `media-edits` so badges show.

## 7. Checkpoints

- 2026-09-24 E1: plan written.
- 2026-09-24 E1 shipped. **UI** `./photo-editor` subpath (8a33f0d1 = 2.389.9, 9b533568 = 2.389.14): `model.ts`
  (types, `setOpIn`/`removeOpIn`/`isNeutralOp`/`effectiveOps`, `paramsFromOps`, `adjustRgb` = the reference
  per-pixel math), `adjustRenderer.ts` (WebGL2, one texture upload per photo, one draw per op change; CSS
  filter fallback), `AdjustedImageCanvas`, `PhotoCompareCanvas`, `PhotoEditorTopBar`, `PhotoFilmstrip`,
  `PhotoEditorShell` + `PhotoEditorStatusBar` (`applied` prop: No edits / Applied / Not applied), photo icons.
  **RE** `/media/:mediaId/edit` → `pages/MediaPhotoEditorPage.tsx`; `hooks/usePhotoEdit.ts` (the §4 contract +
  E2's asks: `suggestionId` per proposal, `parentVersion`, `currentVersion`, `restore`, `reload`);
  `hooks/usePhotoSet.ts` (set = same folder, heads via `GET /edits?fileIds=`, tolerant of either an array or a
  map under `heads`); catalog cards link to the editor. `?suggest=exposure:0.15,highlights:-12,shadows:18`
  proposes ops on load (the mockup's state, for audits). **Seed** `node scripts/seed-media-photos.mjs`
  (12 procedurally painted street scenes, `audit-new-york-walk/L1040604…15.DNG`, thumb + 1568px
  `previewImageId` uploaded as `media-walker`; idempotent; `--paint-only <dir>` to look at them).
  L1040606 = `7728d2304a8ec4510d8b63b41efd080fa9fe26d4d1f4bdcf7c5ae19e96048f5e`.
- E1 open: the saved render (PA `adjust-layer` with the new kinds — E2 claimed it) must use `adjustRgb`'s math
  so the kept result matches the preview; masked ops do not render in the live preview yet; the app's top nav
  stays above the editor (the mockup is a bare window).
