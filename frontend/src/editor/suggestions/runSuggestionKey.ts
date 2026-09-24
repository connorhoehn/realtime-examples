// frontend/src/editor/suggestions/runSuggestionKey.ts
//
// NFR #213 — which agent run a suggestion key belongs to.
//
// platform-api writes an agent run's marks as
//
//     agent:haiku~<runId>@<epochMs>        (one apply step)
//     agent:haiku~<runId>.<n>@<epochMs>    (the n-th arm of a looped apply)
//
// so two runs on one page never share a key, and a margin Accept names exactly
// one run. Keys written before that (`agent:haiku@<ten-minute bucket>`) are
// LEGACY: shared by every run in the bucket, they prove no run, and callers
// treat them conservatively (never settle a comment they can't tie to one run).
// Mirrors `suggestionKeyRunId` in platform-api `documentAgentOps.ts`.

export const SUGGESTION_RUN_SEPARATOR = '~';

/** The run a suggestion key names, or null for a person's or a legacy key. */
export function suggestionKeyRunId(key: string | null | undefined): string | null {
  if (!key) return null;
  const at = key.lastIndexOf('@');
  const user = at >= 0 ? key.slice(0, at) : key;
  const sep = user.lastIndexOf(SUGGESTION_RUN_SEPARATOR);
  if (sep < 0) return null;
  const run = user.slice(sep + 1).replace(/\.\d+$/, '');
  return run || null;
}
