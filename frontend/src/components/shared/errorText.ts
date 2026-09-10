/**
 * One place that turns an internal error string into something a person can
 * act on — without throwing the internal string away.
 *
 * ── Why the boundary is HERE ──────────────────────────────────────────
 *
 * The activity rail was showing everyone, on every page, lines like
 *
 *   Grace Wilson pipeline run failed: claude exited 1: Error: Input must be
 *   provided either through stdin or as a prompt argument when using --print
 *
 * and the recording panel was showing
 *
 *   Transcript — failed: enqueue failed: [durable-transport] publish to
 *   "transcription-job-queued" failed after 3 attempts: fetch failed
 *
 * Two other places were considered for the fix and both are wrong:
 *
 *   • THE PRODUCER. Tempting, and wrong twice over. Those strings are the
 *     honest record — `claude exited 1: <stderr>` is exactly what an
 *     operator needs, and it is already what the logs and the run-detail
 *     page carry. Rewriting at the source destroys information for the
 *     people who need it most. And we do not own most of the producers:
 *     `webhook: fetch failed` is distributed-core's, the
 *     `[durable-transport]` prefix is event-catalog's, the "X-Api-Key" text
 *     is the Anthropic SDK's. A boundary you cannot put in front of every
 *     producer is not a boundary; it is whack-a-mole.
 *
 *   • THE RENDERER. Also wrong, and the codebase already proves it: FOUR
 *     components print the same pipeline failure (the rail via
 *     activityText, the doc ActivityFeed via the same, and ActivityPanel +
 *     BigBrotherPanel each with their own copy-pasted `${d.error}`). A fix
 *     applied per renderer is a fix that drifts, because that is precisely
 *     what those two copies already did.
 *
 * So: one formatter, on the DISPLAY side of the boundary, called by every
 * renderer. Producers keep telling the truth; the screen decides how much
 * of it leads.
 *
 * ── What it does NOT do ───────────────────────────────────────────────
 *
 * It does not replace unknown errors with an apology. "Something went
 * wrong" is worse than the raw string, not better: this app has a good
 * habit of saying WHY, and a generic message throws that away and leaves
 * the user with nothing to search, quote, or report. So an error we do not
 * recognise keeps its own words — cleaned of machine noise (bracketed
 * transport prefixes, doubled `Error:`) and cut to one line. Recognition
 * only ever UPGRADES a message; it never blanks one.
 *
 * The full original always survives in `.detail`, for a title attribute, a
 * disclosure, or a copy control — see <TechnicalDetails/> in ui-components.
 */

export interface ExplainedError {
  /** A sentence to lead with. Never empty, never a generic apology. */
  summary: string;
  /**
   * The original text, verbatim, or null when it added nothing over the
   * summary (i.e. we did not rewrite it). A caller can render this behind a
   * disclosure and skip the affordance entirely when it is null.
   */
  detail: string | null;
}

/** Machine framing that is never worth a reader's attention. */
function stripNoise(raw: string): string {
  return raw
    // `[durable-transport] `, `[pipeline-engine] ` — the emitting module.
    .replace(/^\s*\[[a-z0-9-]+\]\s*/i, '')
    // Node stringifies nested causes into `Error: Error: Error: ...`.
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

/** One line, bounded. Long enough to keep a cause, short enough for a row. */
function firstLine(raw: string, max = 160): string {
  const line = stripNoise(raw.split('\n')[0] ?? '');
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * Recognised causes. Ordered most-specific first: a durable-transport
 * failure is also a "fetch failed", and the queue-name version says more.
 *
 * Every entry names the thing that broke AND what it means for the reader.
 * If a rule cannot manage both, it does not belong here — the raw text is a
 * better answer than a vague one.
 */
const RULES: Array<{ test: RegExp; explain: (m: RegExpMatchArray) => string }> = [
  // event-catalog's durable transport could not reach the queue service.
  {
    test: /publish to "([^"]+)" failed after (\d+) attempts/i,
    explain: (m) =>
      `The job couldn't be queued — the event service didn't answer after ${m[2]} tries. Nothing was lost; it can be retried once the service is back.`,
  },
  // The Claude CLI ran with no prompt. A misconfigured step, not an outage.
  {
    test: /Input must be provided either through stdin or as a prompt argument/i,
    explain: () =>
      'The step ran with an empty prompt, so the model had nothing to answer. Check the step\'s prompt field.',
  },
  // Anthropic SDK constructed without credentials in this environment.
  {
    test: /"X-Api-Key" or "Authorization" headers to be explicitly omitted|apiKey.*(?:must be|is required)/i,
    explain: () =>
      'No Anthropic API key is configured for this environment, so the model could not be called.',
  },
  // The CLI itself failed. Keep its stderr — it is usually the real answer.
  {
    test: /^claude exited (\d+):\s*([\s\S]*)$/i,
    explain: (m) => {
      const stderr = firstLine(m[2] ?? '', 120);
      return stderr
        ? `The Claude CLI stopped with an error: ${stderr}`
        : `The Claude CLI stopped with exit code ${m[1]}.`;
    },
  },
  // distributed-core's webhook action got a response, just not a good one.
  {
    test: /webhook: HTTP (\d{3})\b\s*(.*)$/i,
    explain: (m) =>
      `The webhook endpoint answered ${m[1]}${m[2] ? ` (${m[2].trim()})` : ''}, so the step could not complete.`,
  },
  {
    test: /^webhook:\s*fetch failed/i,
    explain: () =>
      "The webhook endpoint couldn't be reached. Check that the URL is right and the service is up.",
  },
  // Node/undici's opaque connection failure, and its named variants.
  {
    test: /\bfetch failed\b|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up/i,
    explain: () =>
      "A service this depends on couldn't be reached. It's usually a restart or a network blip — retrying is the right first move.",
  },
  {
    test: /\b(?:timed? ?out|ETIMEDOUT|deadline exceeded)\b/i,
    explain: () => 'It took too long to respond and gave up. Retrying often works.',
  },
  {
    test: /\b(429|rate limit(?:ed)?|too many requests)\b/i,
    explain: () => 'Rate limited upstream. It should succeed again shortly.',
  },
];

/**
 * Explain one raw error string.
 *
 * @param raw    Whatever the producer said. Empty/absent is handled.
 * @param fallback What to say when there is no raw text at all — the one
 *                 case where a generic line is the honest answer, because
 *                 there is genuinely nothing to report.
 */
export function explainError(
  raw: string | null | undefined,
  fallback = 'It failed, and no reason was reported.',
): ExplainedError {
  const original = typeof raw === 'string' ? raw.trim() : '';
  if (!original) return { summary: fallback, detail: null };

  for (const rule of RULES) {
    const m = original.match(rule.test);
    if (m) return { summary: rule.explain(m), detail: original };
  }

  // Unrecognised: the producer's own words, tidied. `detail` stays null when
  // tidying changed nothing, so a caller doesn't offer to reveal a string
  // the reader is already looking at.
  const summary = firstLine(original);
  return {
    summary: summary || fallback,
    detail: summary === original ? null : original,
  };
}

/** Convenience for one-line surfaces: the sentence only. */
export function explainErrorSummary(raw: string | null | undefined, fallback?: string): string {
  return explainError(raw, fallback).summary;
}
