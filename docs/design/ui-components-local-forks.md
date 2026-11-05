# Local copies of ui-components components (audited at 2.501.0, 2026-11-04)

An audit found eight frontend files that look like reimplementations of
`@connorhoehn/ui-components` exports. With the 2.501.0 upgrade, each was
either replaced by the library version or kept, and the ones kept are listed
here with what is blocking the swap.

## Replaced or deleted

- `components/doc-editor/CommentThread.tsx`: deleted. `SectionComments` now
  renders `CommentThreadNode` and `countAllComments` from
  `@connorhoehn/ui-components/doc-editor`, whose props are a superset of the
  local ones. The library keeps its @mention helpers internal, so
  `detectMention` and `insertMention` moved to `doc-editor/commentMentions.ts`.
- `components/doc-editor/ParticipantAvatars.tsx`: deleted. It was an adapter
  over `PresenceAvatars` that nothing imported.
- `components/CollapsedIconStrip.tsx`: deleted. It was a re-export of the
  library component that nothing imported.
- `components/CollapsibleSidebar.tsx` and its test: deleted. This was the old
  Workspace sidebar (rooms, conversations, activity and document lists). It
  was unmounted in 3524a87b because every section it showed has its own page,
  and after that only its test still imported it.

## Kept

- `components/doc-editor/ActivityFeed.tsx` (158 lines). The library's
  `doc-editor` `ActivityFeed` takes only `{ events, participants }` and maps
  events to text itself. It has no phrases for `doc.mention`,
  `doc.resolve_thread`, `doc.unresolve_thread`, `doc.share_to_room`,
  `doc.canvas_converted`, `doc.lifecycle`, reactions, chat or failed pipeline
  runs (`activityPhrase` / `explainErrorSummary` in
  `components/shared/activityText.ts`). Swapping would show those events as
  raw ids. **Blocked on:** a `describe(event)` or `renderEvent` prop on the
  library's `ActivityFeed`. The root `ActivityFeed` is a rotating ticker, not
  a log, so it does not fit either.
- `components/AppLayout.tsx` (886 lines). This is not a copy. It is already
  built on the library `AppShell` and holds app wiring: domain providers,
  navigation, call toolbar, docked video, dev identity banner and
  `useFullBleedRoute`. The library's `AppLayout` is deprecated in favour of
  `AppShell` as of 2.501.0. Nothing is left to swap. The next step is
  `AppShell layout="fill"` in place of local full-bleed handling.
- `components/pipelines/PipelineEditorPage.tsx` (2026 lines). Its editor core
  already comes from the library (`PipelineEditorProvider`,
  `PipelineEditorServicesProvider`). The library's `PipelineEditorPage()`
  takes no props, so it cannot accept the host-side work this file does:
  authenticated image URLs (`useAuthedImageUrl`), server step kinds
  (`useStepKinds` and executable types), a remote existence check before
  redirecting a stale URL, trigger input keys, the patch UI and the tag
  toggle. **Blocked on:** a library page that takes those as props or
  services, or slots for the header, sidebar tabs and debug tab.
- `components/doc-editor/DocumentEditorPage.tsx` (3539 lines). The library's
  `DocumentEditorPage` is the older reference editor, and the sectioned
  editor is deprecated in favour of `CanvasDocumentView`. The local page has
  features the library one does not: `embedded`, `callDock` and
  `onTitleChange` props, AI proposals and suggestion mode, the finalize
  confirmation, reader and review modes, `DocumentBottomRowDock`, and
  `isDocumentLocked`, which tests import. **Blocked on:** moving this page to
  the page editor (`CanvasDocumentView`) rather than the library's sectioned
  `DocumentEditorPage`. This is a migration, not a drop-in swap.
