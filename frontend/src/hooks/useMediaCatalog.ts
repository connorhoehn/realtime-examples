// frontend/src/hooks/useMediaCatalog.ts
//
// The catalog the host walker builds — read newest-first, a page at a time.
// App glue over one REST surface (platform-api /api/media/catalog); it is not
// a realtime hook because a catalog row changes when a run writes it, not
// when someone is looking.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export interface MediaCatalogRow {
  fileId: string;
  root: string;
  path: string;
  relPath: string;
  sizeBytes: number;
  mimeType: string;
  kind: 'image' | 'video' | 'other';
  width: number | null;
  height: number | null;
  capturedAt: string | null;
  modifiedAt: string;
  shotAt: string;
  cameraId: string | null;
  dhash: string | null;
  burstId: string;
  burstSize: number;
  isRepresentative: boolean;
  imageId: string | null;
  scene: string | null;
  sceneConfidence: number | null;
  caption: string | null;
  catalogedAt: string;
  runId: string | null;
}

interface CatalogPage { items: MediaCatalogRow[]; cursor: string | null }

export interface UseMediaCatalogReturn {
  items: MediaCatalogRow[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => void;
}

export function useMediaCatalog(idToken: string | null, pageSize = 120): UseMediaCatalogReturn {
  const [items, setItems] = useState<MediaCatalogRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may land; a refresh racing a load-more would
  // otherwise append a stale page under a fresh first page.
  const gen = useRef(0);

  const fetchPage = useCallback(async (after: string | null, replace: boolean) => {
    const my = ++gen.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(pageSize) });
      if (after) qs.set('cursor', after);
      const res = await fetch(`${PLATFORM_API_URL}/api/media/catalog?${qs}`, {
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      });
      if (!res.ok) throw new Error(`catalog ${res.status}`);
      const page = (await res.json()) as CatalogPage;
      if (my !== gen.current) return;
      setItems((cur) => (replace ? page.items : [...cur, ...page.items]));
      setCursor(page.cursor);
      setHasMore(page.cursor !== null);
    } catch (err) {
      if (my !== gen.current) return;
      setError((err as Error).message);
    } finally {
      if (my === gen.current) setLoading(false);
    }
  }, [idToken, pageSize]);

  useEffect(() => { void fetchPage(null, true); }, [fetchPage]);

  return {
    items,
    loading,
    error,
    hasMore,
    loadMore: () => { if (!loading && cursor) void fetchPage(cursor, false); },
    refresh: () => { void fetchPage(null, true); },
  };
}
