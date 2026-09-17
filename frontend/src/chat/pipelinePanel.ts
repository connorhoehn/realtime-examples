// frontend/src/chat/pipelinePanel.ts
//
// A pipeline definition addressed as a side panel: `?panel=pipeline:<id>`.
//
// The sibling of `runPanel.ts`. That one opens what a pipeline DID once; this
// one opens what a pipeline IS. Both sit beside the conversation rather than
// replacing it, because in both cases the point is to look at the thing while
// still talking about it.
//
// The id is the pipeline id verbatim — no composite to parse, unlike a run's
// `<pipelineId>:<runId>`. That does mean a pipeline id containing a colon
// (platform-api mints some, e.g. `doc-auto:54dfc96d:73770dc2`) has to survive
// the round trip, which is why the id is taken as the whole remainder of the
// panel string rather than split on ':'.

import { sidePanelToSearch, type ChatSidePanelRef } from '@connorhoehn/ui-components/social';

/** The full editor page for a pipeline. */
export function pipelinePagePath(pipelineId: string): string {
  return `/pipelines/${encodeURIComponent(pipelineId)}`;
}

/** The pipeline's structure, as a side-panel ref. */
export function pipelinePanelRef(pipelineId: string): ChatSidePanelRef {
  return { kind: 'pipeline', id: pipelineId };
}

/**
 * The pipeline id a panel ref names, or null when the ref is some other kind.
 *
 * Deliberately total on the id: everything after `pipeline:` belongs to the
 * pipeline, colons included.
 */
export function parsePipelinePanelId(panel: ChatSidePanelRef): string | null {
  if (panel.kind !== 'pipeline') return null;
  return panel.id.length > 0 ? panel.id : null;
}

/**
 * Where a pipeline opens from a link: the given conversation with the pipeline
 * beside it, or the chat page with no conversation (which shows the Activity
 * feed) when no channel is known.
 */
export function pipelinePanelHref(
  pipelineId: string,
  opts: { channel?: string; conversationPath?: (channel: string) => string } = {},
): string {
  const search = sidePanelToSearch(pipelinePanelRef(pipelineId));
  const base =
    opts.channel && opts.conversationPath ? opts.conversationPath(opts.channel) : '/social/chat';
  return `${base}?${decodeURIComponent(search.toString())}`;
}
