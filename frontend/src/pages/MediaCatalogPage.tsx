// frontend/src/pages/MediaCatalogPage.tsx
//
// What the drive walker has catalogued: every file, newest first, with the
// burst it belongs to and the scene one frame of that burst was classified
// as. A burst is shown once — its representative frame, badged with the
// count — because forty frames of one moment is a wall, not a library.

import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button, Chip, EmptyState, FilterChip, ImageThumbnail, PageHeader, SearchInput } from '@connorhoehn/ui-components';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useMediaCatalog, type MediaCatalogRow } from '../hooks/useMediaCatalog';
import { useAuthedMediaSrc } from '../hooks/useAuthedAttachmentSrc';
import { PLATFORM_API_URL } from '../utils/platformApi';

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

function shotLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function MediaCatalogPage() {
  const { idToken } = useIdentityContext();
  const catalog = useMediaCatalog(idToken);
  const imageSrc = useAuthedMediaSrc();
  const [query, setQuery] = useState('');
  const [scene, setScene] = useState<string | null>(null);
  const [showAllFrames, setShowAllFrames] = useState(false);

  const scenes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of catalog.items) if (r.scene) counts.set(r.scene, (counts.get(r.scene) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [catalog.items]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.items.filter((r) => {
      if (!showAllFrames && !r.isRepresentative) return false;
      if (scene && r.scene !== scene) return false;
      if (!q) return true;
      return r.relPath.toLowerCase().includes(q)
        || (r.cameraId ?? '').toLowerCase().includes(q)
        || (r.scene ?? '').toLowerCase().includes(q)
        || (r.caption ?? '').toLowerCase().includes(q);
    });
  }, [catalog.items, query, scene, showAllFrames]);

  const bursts = catalog.items.filter((r) => r.isRepresentative && r.burstSize > 1).length;

  return (
    <div data-testid="media-catalog-page" className="flex h-full min-h-0 flex-col gap-4 p-6">
      <PageHeader
        title="Media"
        description="What the drive walker has catalogued: one frame per burst, with its scene."
        actions={
          <Button variant="secondary" size="sm" onClick={catalog.refresh} disabled={catalog.loading} data-testid="media-refresh">
            Refresh
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} onClear={() => setQuery('')} placeholder="Search paths, cameras, scenes" data-testid="media-search" />
        {scenes.map(([name, n]) => (
          <FilterChip
            key={name}
            active={scene === name}
            onClick={() => setScene(scene === name ? null : name)}
            size="sm"
            data-testid={`media-scene-${name.replace(/\s+/g, '-')}`}
          >
            {name} · {n}
          </FilterChip>
        ))}
        <FilterChip active={showAllFrames} onClick={() => setShowAllFrames((v) => !v)} size="sm" data-testid="media-all-frames">
          {showAllFrames ? 'Every frame' : `One per burst${bursts ? ` · ${bursts} bursts` : ''}`}
        </FilterChip>
      </div>

      {catalog.error && (
        <EmptyState title="The catalog could not be read" description={catalog.error} />
      )}

      {!catalog.error && catalog.items.length === 0 && !catalog.loading && (
        <EmptyState
          title="Nothing catalogued yet"
          description={
            <>
              Run the walker against a drive and the first batches appear here as their runs finish.{' '}
              <code className="rounded bg-surface-panel px-2 py-1 text-xs text-text-secondary" data-testid="media-walker-hint">
                MEDIA_ROOT=/Volumes/nvme/Photos tilt trigger media-walker-host
              </code>
            </>
          }
        />
      )}

      {!catalog.error && !catalog.loading && catalog.items.length > 0 && shown.length === 0 && (
        <EmptyState title="No matching media" description="Try a different search or clear the filters." />
      )}

      {shown.length > 0 && (
        <div className="grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 overflow-y-auto" data-testid="media-grid">
          {shown.map((r) => <MediaCard key={r.fileId} row={r} src={r.imageId ? imageSrc(`${PLATFORM_API_URL}/api/images/${encodeURIComponent(r.imageId)}`) : null} />)}
        </div>
      )}

      {catalog.hasMore && (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" onClick={catalog.loadMore} disabled={catalog.loading} data-testid="media-load-more">
            {catalog.loading ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </div>
  );
}

function MediaCard({ row, src }: { row: MediaCatalogRow; src: string | null | undefined }) {
  const name = basename(row.relPath);
  return (
    <Link to={`/media/${row.fileId}/edit`} className="block rounded-lg text-inherit no-underline hover:ring-2 hover:ring-accent-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" aria-label={`Edit ${name}`}>
    <figure className="m-0 flex flex-col gap-1 rounded-lg border border-border bg-surface p-2" data-testid={`media-card-${row.fileId.slice(0, 12)}`}>
      <div className="relative">
        <ImageThumbnail
          src={src ?? ''}
          alt={row.caption ?? name}
          size="lg"
          aspectRatio="square"
          loading="lazy"
          className="w-full"
          fallback={<span className="text-xs text-text-tertiary">{src === undefined ? 'Loading preview…' : 'Preview unavailable'}</span>}
        />
        {row.burstSize > 1 && (
          <span className="absolute right-1 top-1" data-testid="media-burst-badge">
            <Chip tone="accent" size="xs" mono>×{row.burstSize}</Chip>
          </span>
        )}
      </div>
      <figcaption className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[12px] font-semibold text-text-primary" title={row.path}>{name}</span>
        <span className="flex flex-wrap items-center gap-1">
          {row.scene ? <Chip tone="info" size="xs">{row.scene}</Chip> : <Chip tone="neutral" size="xs">unclassified</Chip>}
        </span>
        <span className="truncate text-[11px] text-text-tertiary">
          {[shotLabel(row.shotAt), row.cameraId].filter(Boolean).join(' · ')}
        </span>
      </figcaption>
    </figure>
    </Link>
  );
}

export default MediaCatalogPage;
