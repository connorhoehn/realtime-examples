// frontend/src/api/rateLimitGate.ts
//
// Global client-side backoff for platform-api rate limits (HTTP 429).
//
// The API budgets reads per subject (200 GET/min). One page fanning out
// requests can exhaust the budget for EVERY other pipeline surface — the
// audited failure mode was /pipelines/runs burning the budget and then
// /pipelines itself dying on an unhandled `loadPipelineRemote failed (429)`.
//
// The gate is deliberately tiny: the first 429 anywhere opens a cool-down
// window (Retry-After when the server sends it, else DEFAULT_COOLDOWN_MS).
// While the window is open, pipeline fetch helpers short-circuit to their
// local/cache fallbacks instead of piling more requests onto a budget that
// is already exhausted — backing off instead of cascading.

const DEFAULT_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 120_000;

let cooldownUntil = 0;

/** Error thrown (by callers) when a request was rate limited or suppressed
 * by an open cool-down window. Fetch wrappers treat it like a network
 * failure: fall back to cache, never crash the page. */
export class RateLimitedError extends Error {
  constructor(message = 'rate limited (429) — backing off') {
    super(message);
    this.name = 'RateLimitedError';
  }
}

/** True while the backoff window from a previous 429 is still open. */
export function isRateLimited(now = Date.now()): boolean {
  return now < cooldownUntil;
}

/**
 * Record a 429. `retryAfter` is the raw `Retry-After` header value when the
 * server sent one (seconds); malformed/absent values use the default window.
 */
export function noteRateLimited(retryAfter?: string | null, now = Date.now()): void {
  let ms = DEFAULT_COOLDOWN_MS;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      ms = Math.min(seconds * 1000, MAX_COOLDOWN_MS);
    }
  }
  cooldownUntil = Math.max(cooldownUntil, now + ms);
}

/**
 * Guard for fetch wrappers: throws RateLimitedError when the window is open
 * (so the caller takes its cache/fallback path WITHOUT a network round-trip),
 * and records + throws when a response comes back 429.
 */
export function throwIfRateLimited(): void {
  if (isRateLimited()) throw new RateLimitedError('rate limit cool-down active — using cached data');
}

/** Inspect a fetch Response; on 429 opens the cool-down and throws. */
export function checkResponseForRateLimit(res: Response): void {
  if (res.status === 429) {
    noteRateLimited(res.headers.get('retry-after'));
    throw new RateLimitedError('platform-api returned 429');
  }
}

/** Test hook — reset the module-level window. */
export function resetRateLimitGate(): void {
  cooldownUntil = 0;
}
