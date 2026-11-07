import { useCallback, useContext } from 'react';
import { UNSAFE_LocationContext, useNavigate, type NavigateFunction, type NavigateOptions, type To } from 'react-router';

/**
 * Security review 2026-11-07, package 17: `?as=` picks who the tab is in the
 * dev-bypass build. It is a development feature, so it exists only in a
 * development build: Vite replaces `import.meta.env.DEV` with `false` in a
 * production bundle, which makes every reader below return "no override" and
 * lets the bundler drop the rest. Read at call time so tests can stub it.
 */
function devIdentityLinksEnabled(): boolean {
  return import.meta.env.DEV === true;
}

/**
 * The one spelling of a `?as=` value the app emits: the first name, lower
 * case (`frank`), or an e2e subject (`e2e-frank-abc1`). Both `?as=frank` and
 * `?as=dev-frank` (the user id the run cards, bylines and grants show) are
 * accepted on the way in and mean the same person; `dev-` is the id prefix
 * `useAuth` adds, never part of the name. Empty and blank are no override.
 */
export function normalizeDevIdentityParam(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.startsWith('dev-') ? trimmed.slice(4) || null : trimmed;
}

/** The tab's `?as=` override from a search string, in its canonical form (or null). */
export function devIdentityParam(search: string | null | undefined): string | null {
  if (!devIdentityLinksEnabled()) return null;
  return normalizeDevIdentityParam(new URLSearchParams(search ?? '').get('as'));
}

export type DevIdentityOverride =
  | { kind: 'named'; first: string }
  | { kind: 'e2e'; sub: string; base: string | null }
  | { kind: 'unknown'; requested: string; normalized: string };

/**
 * What a `?as=` value asks for, against the dev roster's first names.
 * `unknown` is a value that names nobody — the caller shows it, never
 * silently lands the tab as someone else.
 */
export function resolveDevIdentityOverride(raw: string | null | undefined, firstNames: readonly string[]): DevIdentityOverride | null {
  if (!devIdentityLinksEnabled()) return null;
  const normalized = normalizeDevIdentityParam(raw);
  if (!normalized) return null;
  const named = firstNames.find((n) => n.toLowerCase() === normalized);
  if (named) return { kind: 'named', first: named };
  const e2e = /^e2e-([a-z]+)(?:-[a-z0-9]+)*$/.exec(normalized);
  if (e2e) {
    const base = firstNames.find((n) => n.toLowerCase() === e2e[1]) ?? null;
    return { kind: 'e2e', sub: `dev-${normalized}`, base };
  }
  return { kind: 'unknown', requested: (raw ?? '').trim(), normalized };
}

/**
 * Put the current tab's `?as=` dev-identity override onto an in-app path.
 *
 * Identity in dev is per-tab sessionStorage (`useAuth`'s `getDevIdentity`),
 * seeded from `?as=`. A link built without it still works in the same tab,
 * but a reload after a later session reset, a copied link, or a new tab reads
 * the URL — and lands as whoever that tab already was, which for a document
 * behind a per-document policy means a refusal. So every link the app builds
 * carries it, the way the work-graph drilldowns and run cards always have.
 *
 * - `currentSearch` is `location.search` (with or without the leading `?`).
 * - An `as` already on `path` wins; one is never invented when there is none.
 * - Existing query parameters and a `#fragment` on `path` are kept.
 */
export function carryDevIdentity(path: string, currentSearch: string | null | undefined): string {
  const as = devIdentityParam(currentSearch);
  if (!as) return path;
  const hashAt = path.indexOf('#');
  const hash = hashAt >= 0 ? path.slice(hashAt) : '';
  const beforeHash = hashAt >= 0 ? path.slice(0, hashAt) : path;
  const queryAt = beforeHash.indexOf('?');
  const pathname = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const params = new URLSearchParams(queryAt >= 0 ? beforeHash.slice(queryAt + 1) : '');
  if (params.has('as')) return path;
  params.set('as', as);
  return `${pathname}?${params.toString()}${hash}`;
}

/**
 * `carryDevIdentity` bound to the current route's search string.
 *
 * Tolerates having no Router (tests, embeds), like `useNavigateOptional`:
 * the router's location when there is one, else the window's at call time.
 */
export function useCarryDevIdentity(): (path: string) => string {
  const routed = (useContext(UNSAFE_LocationContext) as { location?: { search?: string } } | null)?.location?.search;
  return useCallback(
    (path: string) => carryDevIdentity(
      path,
      routed ?? (typeof window !== 'undefined' ? window.location.search : ''),
    ),
    [routed],
  );
}

/**
 * `useNavigate()` whose string paths carry the tab's `?as=`.
 *
 * For a page with many link builders (the Messages page has a dozen), one
 * swap at the top instead of a wrapper at every call. Object destinations
 * (`{ pathname, search }`) and history deltas pass through untouched: a
 * caller building its own search already starts from `location.search`.
 */
export function useNavigateWithIdentity(): NavigateFunction {
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  return useCallback(
    ((to: To | number, options?: NavigateOptions) => {
      if (typeof to === 'number') return navigate(to);
      return navigate(typeof to === 'string' ? withIdentity(to) : to, options);
    }) as NavigateFunction,
    [navigate, withIdentity],
  );
}
