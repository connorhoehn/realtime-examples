// frontend/src/lib/captureContext.ts
//
// What was on screen when the user pressed Transcribe.
//
// `useVoiceCapture` calls `sampleContext()` twice per utterance — once at the
// press, once at the release — and latches the target from the FIRST one. The
// sample therefore has to be readable imperatively, at an arbitrary instant,
// and reading it must not disturb anything.
//
// That is why this is a module-level registry rather than a React context. A
// context holding "the currently focused section" would re-render every
// consumer on every focus change, which for the toolbar means re-rendering it
// on every click inside the document — a real cost for a value nobody renders.
// Publishers push; the sampler pulls; nothing subscribes.
//
// Nothing here infers anything. It reports what a page explicitly said, and
// `buildCaptureSample` combines that with the route. The ladder in
// realtime-modules' contextFrame.ts decides what to do with it, and if a page
// reports nothing the sample degrades honestly to route grain.

import type { CaptureContextSample } from '@connorhoehn/realtime-modules/client/voice';

/** What a page has told us about its own focus, if anything. */
interface FocusReport {
  sectionId: string;
  /**
   * Opaque intra-section position. Nothing publishes this today — see
   * `reportFocusedSection` for what selection grain would require.
   */
  relPos?: string;
}

let focusReport: FocusReport | null = null;

/**
 * A page reports which of its sections currently holds focus, or null when
 * none does. Call it on focus change and on unmount.
 *
 * Upgrading this to SELECTION grain (the ladder's top rung, `confidence:
 * 'exact'`) needs two things this deliberately does not reach for:
 *   - the live selection range out of the editor, and
 *   - a Yjs relative position encoded from it, so the anchor survives other
 *     people editing the same paragraph.
 * Both live behind the editor's `register(sectionId, editor)` seam, which is
 * owned elsewhere right now. Until then a spoken remark lands on the section,
 * which is exactly the grain the document-comments table stores anyway.
 */
export function reportFocusedSection(sectionId: string | null): void {
  focusReport = sectionId ? { sectionId } : null;
}

/** Test seam / hard reset. */
export function __resetCaptureContext(): void {
  focusReport = null;
}

/**
 * Read the route entity out of a pathname.
 *
 * Only `/documents/:documentId` is claimed today. Every other route returns
 * undefined, which makes the ladder resolve to `tier: 'none'` — capture still
 * works and still transcribes, the transcript simply has nowhere to attach and
 * says so, rather than being filed against whatever happened to be nearby.
 */
export function routeEntityFor(
  pathname: string,
): { entityType: string; entityId: string } | undefined {
  const doc = /^\/documents\/([^/]+)/.exec(pathname);
  if (doc?.[1]) return { entityType: 'document', entityId: decodeURIComponent(doc[1]) };
  return undefined;
}

/**
 * The sample handed to `useVoiceCapture`. Synchronous and cheap — it runs
 * before the microphone permission prompt, and a sample taken after that
 * prompt resolves describes a different screen.
 *
 * A stale focus report from a page we have since navigated away from would be
 * worse than no report at all, so focus is only carried when a route entity is
 * actually present.
 */
export function buildCaptureSample(pathname: string): CaptureContextSample {
  const route = routeEntityFor(pathname);
  if (!route) return {};
  return {
    route,
    ...(focusReport
      ? { focusedSection: { sectionId: focusReport.sectionId, ...(focusReport.relPos ? { relPos: focusReport.relPos } : {}) } }
      : {}),
  };
}
