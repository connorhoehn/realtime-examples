// frontend/src/components/pipelines/context/NodeRuntimeBridge.tsx
//
// Host-injection bridge for ui-components pipeline node components
// (ui-components v2.34.0+ `PipelineNodeRuntimeProvider` seam).
//
// Problem (recorded in gateway commit 74e4c308): node components imported
// from @connorhoehn/ui-components/pipelines (VisionNode, GenerateNode,
// NodeThumbStrip flows, …) read live run state via ui-components' BUNDLED
// PipelineRunsContext — which has no provider mounted in this app. Every
// imported node therefore rendered liveStep=null: no live thumbnails, no
// synthesizing previews, no streaming footers.
//
// Fix: mount this bridge INSIDE the gateway's own <PipelineRunsProvider>
// scope (it's mounted app-globally by PipelinesDomainProvider). It derives
// a `PipelineNodeRuntimeValue` from the gateway runs store —
// `getLatestStepForNode` folds the gateway runs map with the exact same
// lookup as the gateway-local `useLatestStepForNode`, and `retryFromStep`
// delegates to the gateway retry-from-step machinery — and feeds it to
// ui-components' `useLatestStepForNode` / `useRetryFromStep` via
// <PipelineNodeRuntimeProvider>.
//
// Contract (per ui-components): `getLatestStepForNode` must get a NEW
// function identity whenever the host store changes — consumers memoize on
// it. We useCallback on the runs map reference, which the runs provider
// replaces on every fold.

import { useCallback, useContext, useMemo, type ReactNode } from 'react';
import {
  PipelineNodeRuntimeProvider,
  type PipelineNodeRuntimeValue,
} from '@connorhoehn/ui-components/pipelines';
import {
  PipelineRunsContext,
  latestStepForNode,
} from './PipelineRunsContext';
import type { StepExecution } from '../../../types/pipeline';
import { platformAuthHeaders } from '../../../api/platformAuth';

/**
 * ui-components' StepExecution is `declare`d (not exported) in
 * pipelines.d.ts — derive it from the seam's function signature so the
 * mapping below stays honestly type-checked against the installed pin.
 */
type UiStepExecution = NonNullable<
  ReturnType<PipelineNodeRuntimeValue['getLatestStepForNode']>
>;

/**
 * Gateway StepExecution → ui-components StepExecution.
 *
 * The two types are 4-way mirrored and structurally identical except for
 * one drift in the `vision` slot: ui-components requires
 * `vision.analyzed: boolean` while the gateway's is optional (the gateway
 * reducer only sets it once `pipeline.image.vision.analyzed` lands).
 * Normalize `analyzed` to `false` until that event arrives; the gateway's
 * extra vision fields (visionModel / hasSchema / result) are structurally
 * permitted and pass through untouched.
 */
function toUiStepExecution(step: StepExecution): UiStepExecution {
  const { vision, ...rest } = step;
  return {
    ...rest,
    ...(vision ? { vision: { ...vision, analyzed: vision.analyzed ?? false } } : {}),
  };
}

export interface NodeRuntimeBridgeProps {
  children: ReactNode;
}

/**
 * Mount around any subtree that renders ui-components-imported pipeline
 * node components (the editor canvas via `nodeTypes`), at the same level
 * as <PipelineEditorServicesProvider>. Must sit BELOW the gateway's
 * <PipelineRunsProvider>. Degrades gracefully when the runs provider is
 * absent (storybook / isolated test mounts): nodes see liveStep=null and
 * a no-op retry, same as before the seam existed.
 */
export function NodeRuntimeBridge({ children }: NodeRuntimeBridgeProps) {
  const ctx = useContext(PipelineRunsContext);
  const runs = ctx?.runs;
  const retryFromStep = ctx?.retryFromStep;

  // New identity per runs-map change (seam contract) — `runs` is replaced
  // by the provider on every event fold.
  const getLatestStepForNode = useCallback(
    (nodeId: string): UiStepExecution | null => {
      if (!runs) return null;
      const step = latestStepForNode(runs, nodeId);
      return step ? toUiStepExecution(step) : null;
    },
    [runs],
  );

  const value = useMemo<PipelineNodeRuntimeValue>(
    () => ({
      getLatestStepForNode,
      ...(retryFromStep ? { retryFromStep } : {}),
      // A node panel's own call to a protected route (the adjust-layer
      // preview) carries the signed-in bearer, read per request.
      authHeaders: () => platformAuthHeaders(),
    }),
    [getLatestStepForNode, retryFromStep],
  );

  return (
    <PipelineNodeRuntimeProvider value={value}>
      {children}
    </PipelineNodeRuntimeProvider>
  );
}
