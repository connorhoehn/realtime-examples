// useCollapsedSections — which rail sections this person has folded away.
//
// Per browser, because that is what it is: a view preference about one
// window's left column, not a fact about the account. Teams and Slack both
// remember it the same way, and both remember it across a reload — a fold
// that springs back open every time you return is a fold nobody uses twice.
//
// Keyed by the section's NAME ("Pinned", "Channels", "Direct messages",
// "Teams", "Active now") rather than by an index, so adding a section or
// reordering them cannot silently fold the wrong one.

import { useCallback, useState } from 'react';

const KEY = 'social.rail.collapsedSections';

function read(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    // Only the true entries are meaningful; anything else in the blob is
    // either stale or somebody else's, and dropping it keeps the stored
    // object from growing a key per section the user ever looked at.
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => v === true),
    ) as Record<string, boolean>;
  } catch {
    // A browser that refuses storage still gets working sections, just not
    // the memory of them.
    return {};
  }
}

export interface CollapsedSections {
  collapsed: Record<string, boolean>;
  isCollapsed: (label: string) => boolean;
  setCollapsed: (label: string, next: boolean) => void;
}

export function useCollapsedSections(): CollapsedSections {
  const [collapsed, setState] = useState<Record<string, boolean>>(read);

  const setCollapsed = useCallback((label: string, next: boolean) => {
    setState((prev) => {
      const updated = { ...prev };
      if (next) updated[label] = true;
      else delete updated[label];
      try {
        window.localStorage.setItem(KEY, JSON.stringify(updated));
      } catch { /* per-viewer convenience */ }
      return updated;
    });
  }, []);

  const isCollapsed = useCallback((label: string) => collapsed[label] === true, [collapsed]);

  return { collapsed, isCollapsed, setCollapsed };
}

export default useCollapsedSections;
