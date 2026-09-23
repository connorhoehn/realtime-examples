// frontend/src/components/pipelines/hooks/useStepKinds.ts
//
// The catalog of step kinds the server can actually execute.
//
// Backed by GET /api/pipelines/step-kinds. A pipeline node carries its kind as
// a plain string — `transcription:transcribe`, `media:classify` — and until that
// route existed nothing could say which strings were real. The editor drew any
// unrecognised kind as a generic server-step card and said nothing, so a typo
// in an agent-authored definition looked exactly like a working step right up
// until the run failed.
//
// Fetched once per mount and shared through a module-level promise: every
// selected node asks the same question, and the answer changes only when the
// server restarts.

import { useEffect, useState } from 'react';
import { platformAuthHeaders } from '../../../api/platformAuth';

export interface StepKindInfo {
  kind: string;
  source: 'builtin' | 'registered';
  /**
   * What the step does, as the handler describes itself. Optional: a handler
   * that has not been described yet simply omits it, and the panel falls back
   * to saying what it can.
   */
  description?: string;
  /** What it expects in the run context. */
  reads?: string;
  /** What it puts back. */
  emits?: string;
  /**
   * The outgoing handles this kind routes on, when it declares them. Absent
   * means the kind did not say — never "only the defaults".
   */
  outputs?: readonly string[];
  /** The incoming handles, when declared. */
  inputs?: readonly string[];
  /** The payload class this kind needs on its input, when it declares one. */
  consumes?: string;
  /** The payload class its success output carries, when declared. */
  produces?: string;
  /**
   * Fields a node of this kind must carry before it can be published, from the
   * same table the server's publish gate checks.
   */
  requires?: readonly string[];
}

interface StepKindsResponse {
  kinds?: StepKindInfo[];
}

/** In-flight or settled fetch, shared by every caller in the page. */
let inFlight: Promise<Map<string, StepKindInfo>> | null = null;

function stepKindsUrl(): string {
  const base = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
  return `${base}/api/pipelines/step-kinds`;
}

async function fetchStepKinds(): Promise<Map<string, StepKindInfo>> {
  const res = await fetch(stepKindsUrl(), { headers: platformAuthHeaders(), credentials: 'include' });
  if (!res.ok) throw new Error(`step-kinds failed (${res.status})`);
  const body = (await res.json()) as StepKindsResponse;
  return new Map((body.kinds ?? []).map((k) => [k.kind, k]));
}

/** Drops the memoised catalog so the next mount refetches. Test seam. */
export function resetStepKindsCache(): void {
  inFlight = null;
}

export type KindStatus = 'unknown' | 'executable' | 'unrecognised';

export interface UseStepKindsResult {
  /** Every kind the server can execute, sorted. Empty until the catalog loads. */
  kinds: string[];
  /**
   * What the server says this kind does, when its handler describes itself.
   * `null` while the catalog is loading, for an unrecognised kind, and for a
   * registered kind whose handler carries no description yet.
   */
  describe: (kind: string) => StepKindInfo | null;
  /**
   * What the server thinks of a kind.
   *
   * `unknown` while the catalog is loading or unavailable — deliberately NOT
   * 'unrecognised', because telling someone their pipeline is broken on the
   * strength of a failed fetch is worse than saying nothing.
   */
  statusOf: (kind: string) => KindStatus;
  loaded: boolean;
}

/**
 * Ask whether a step kind can run on this server.
 *
 * Never throws and never surfaces an error state: this is an annotation on a
 * config panel, and a panel that works is worth more than an accurate report
 * about why it could not annotate itself.
 */
export function useStepKinds(): UseStepKindsResult {
  const [kinds, setKinds] = useState<Map<string, StepKindInfo> | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!inFlight) inFlight = fetchStepKinds();
    inFlight
      .then((set) => {
        if (!cancelled) setKinds(set);
      })
      .catch(() => {
        // Older server without the route, or a transient failure. Leave the
        // catalog empty; statusOf answers 'unknown' and nothing is claimed.
        if (!cancelled) setKinds(null);
        inFlight = null;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return {
    kinds: kinds ? [...kinds.keys()].sort() : [],
    loaded: kinds !== null,
    describe: (kind: string): StepKindInfo | null => kinds?.get(kind) ?? null,
    statusOf: (kind: string): KindStatus => {
      if (!kinds) return 'unknown';
      return kinds.has(kind) ? 'executable' : 'unrecognised';
    },
  };
}
