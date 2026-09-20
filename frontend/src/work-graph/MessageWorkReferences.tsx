import { useEffect, useMemo, useState } from 'react';
import { WorkReferenceCard } from '@connorhoehn/ui-components/graph';
import type { WorkGraphApiClient } from './api';
import type { WorkReference, WorkReferenceResolution } from './contracts';
import { workReferencesFromMetadata } from './references';

interface MessageWorkReferencesProps {
  metadata: Record<string, unknown> | undefined;
  api: Pick<WorkGraphApiClient, 'resolveReferences'>;
  onSelect(reference: WorkReference): void;
  onOpen(resolution: WorkReferenceResolution): void;
  revalidateMs?: number;
}

function referenceKey(reference: WorkReference): string {
  return JSON.stringify([
    reference.personId,
    reference.day,
    reference.timezone,
    reference.sessionId ?? null,
    reference.target.kind,
    reference.target.id,
  ]);
}

/** Resolve opaque message references for this viewer and keep revocations live. */
export function MessageWorkReferences({
  metadata,
  api,
  onSelect,
  onOpen,
  revalidateMs = 10_000,
}: MessageWorkReferencesProps) {
  const references = useMemo(() => workReferencesFromMetadata(metadata), [metadata]);
  const signature = useMemo(() => references.map(referenceKey).join('\u0000'), [references]);
  const [resolutions, setResolutions] = useState<WorkReferenceResolution[] | null>(null);

  useEffect(() => {
    if (references.length === 0) { setResolutions([]); return; }
    let live = true;
    let running = false;
    const resolve = async () => {
      if (running) return;
      running = true;
      try {
        const next = await api.resolveReferences(references);
        if (live) setResolutions(next);
      } catch {
        if (live) setResolutions(references.map((reference) => ({ reference, state: 'unavailable' })));
      } finally { running = false; }
    };
    setResolutions(null);
    void resolve();
    const timer = window.setInterval(() => { void resolve(); }, revalidateMs);
    const onVisible = () => { if (document.visibilityState === 'visible') void resolve(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', resolve);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', resolve);
    };
  // The signature is the stable identity; callers often recreate metadata.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, signature, revalidateMs]);

  if (references.length === 0) return null;
  const byKey = new Map((resolutions ?? []).map((resolution) => [referenceKey(resolution.reference), resolution]));
  return (
    <div className="mt-2 grid gap-2" data-testid="chat-work-references">
      {references.map((reference) => {
        const resolution = byKey.get(referenceKey(reference));
        const state = resolutions === null ? 'loading' : resolution?.state ?? 'unavailable';
        return (
          <WorkReferenceCard
            key={referenceKey(reference)}
            target={reference.target}
            state={state}
            node={resolution?.node}
            edge={resolution?.edge}
            unavailableLabel="This shared work is no longer available."
            onSelect={() => onSelect(reference)}
            onOpen={resolution?.state === 'available' ? () => onOpen(resolution) : undefined}
          />
        );
      })}
    </div>
  );
}
