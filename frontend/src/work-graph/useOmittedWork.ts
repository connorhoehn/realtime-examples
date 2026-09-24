import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkActivityOmitted } from '@connorhoehn/ui-components/graph';
import type { ViewerWorkNode } from './contracts';
import type { WorkGraphOmittedPage } from './api';

export const OMITTED_PAGE_SIZE = 25;

export type FetchOmittedPage = (after: string | undefined, limit: number, signal: AbortSignal) => Promise<WorkGraphOmittedPage>;

interface State {
  expanded: boolean;
  items: ViewerWorkNode[];
  next?: string;
  loading: boolean;
  error?: string;
}
const COLLAPSED: State = { expanded: false, items: [], loading: false };

/**
 * The "N more earlier" group (NFR #221): the snapshot says how many nodes it
 * held back (`temporal.coverage.omitted`); the items are fetched only when the
 * viewer expands the group, one page at a time. Collapsing drops them, so a
 * later expand starts again from the newest held-back work. A new scope (or a
 * new fetcher, which is per person) resets.
 */
export function useOmittedWork(
  count: number | undefined,
  fetchPage: FetchOmittedPage | undefined,
  scopeKey: string,
): WorkActivityOmitted | undefined {
  const [state, setState] = useState<State>(COLLAPSED);
  const inflight = useRef<AbortController | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    inflight.current?.abort();
    inflight.current = null;
    setState(COLLAPSED);
  }, [scopeKey, fetchPage]);
  useEffect(() => () => inflight.current?.abort(), []);

  const load = useCallback((after: string | undefined) => {
    if (!fetchPage || inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setState((current) => ({ ...current, expanded: true, loading: true, error: undefined }));
    fetchPage(after, OMITTED_PAGE_SIZE, controller.signal).then((page) => {
      if (controller.signal.aborted) return;
      setState((current) => {
        // Keyed pages never overlap, but a node that moved between the cut and
        // this list between two pages must not be listed twice.
        const seen = new Set(current.items.map((item) => item.id));
        return {
          expanded: true,
          loading: false,
          items: [...current.items, ...page.nodes.filter((node) => !seen.has(node.id))],
          ...(page.next ? { next: page.next } : {}),
        };
      });
    }, () => {
      if (controller.signal.aborted) return;
      setState((current) => ({ ...current, loading: false, error: 'Earlier work is unavailable right now.' }));
    }).finally(() => {
      if (inflight.current === controller) inflight.current = null;
    });
  }, [fetchPage]);

  const onExpand = useCallback(() => load(undefined), [load]);
  const onLoadMore = useCallback(() => { if (stateRef.current.next || stateRef.current.error) load(stateRef.current.next); }, [load]);
  const onCollapse = useCallback(() => {
    inflight.current?.abort();
    inflight.current = null;
    setState(COLLAPSED);
  }, []);

  return useMemo(() => {
    if (!count || count < 1 || !fetchPage) return undefined;
    return {
      count,
      expanded: state.expanded,
      items: state.items,
      loading: state.loading,
      ...(state.error ? { error: state.error } : {}),
      hasMore: !!state.next || (state.expanded && !!state.error),
      pageSize: OMITTED_PAGE_SIZE,
      onExpand,
      onCollapse,
      onLoadMore,
    };
  }, [count, fetchPage, state, onExpand, onCollapse, onLoadMore]);
}
