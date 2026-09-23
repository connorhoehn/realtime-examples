import { useCallback, useContext } from 'react';
import { UNSAFE_LocationContext, useNavigate, type NavigateFunction, type NavigateOptions, type To } from 'react-router';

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
  const as = new URLSearchParams(currentSearch ?? '').get('as');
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
