import type { ComponentType } from 'react';
import type {
  CollaborationCapability,
  CollaborationRequest,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphSnapshot,
  WorkGraphSnapshotV2,
  WorkReference,
  WorkReferenceResolution,
  WorkReferenceTarget,
  WorkSourceStatus,
} from '@connorhoehn/realtime-modules/work-graph';
import type {
  ClientWorkGraphActivity,
  ClientWorkGraphState,
  UseWorkGraphResult,
  WorkGraphActivityRequest,
  WorkGraphClientScope,
  WorkGraphClientTransport,
  WorkGraphSnapshotRequest,
  WorkGraphSocketRequest,
} from '@connorhoehn/realtime-modules/client';
import type {
  WorkGraphProps,
  WorkGraphSelection,
  WorkGraphViewport,
} from '@connorhoehn/ui-components/graph';

export type {
  ClientWorkGraphActivity,
  ClientWorkGraphState,
  CollaborationRequest,
  WorkGraphActivityRequest,
  WorkGraphSnapshotRequest,
  UseWorkGraphResult,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphClientScope,
  WorkGraphClientTransport,
  WorkGraphSelection,
  WorkGraphSnapshot,
  WorkGraphSnapshotV2,
  WorkGraphSocketRequest,
  WorkGraphViewport,
  WorkReference,
  WorkReferenceResolution,
  WorkReferenceTarget,
  WorkSourceStatus,
};

export type WorkGraphCapability = CollaborationCapability;
export type WorkGraphComponentProps = WorkGraphProps;
export type WorkGraphComponent = ComponentType<WorkGraphProps>;

export type WorkGraphActionResponse =
  | { kind: 'route'; capability: WorkGraphCapability; path: string }
  | {
    kind: 'source-session';
    capability: WorkGraphCapability;
    sessionId: string;
    connectPath: string;
    expiresAt: string;
  };

/**
 * The selected interval, as the hook wants it. Changing it re-handshakes, so
 * a host must NOT pass the ticking follow-now window here — see
 * `workGraphQueryWindow` in WorkGraphPanel for what is sent instead.
 */
export interface WorkGraphQueryWindow {
  start: string;
  end: string;
  mode?: 'live' | 'as-of';
}

export type UseWorkGraphHook = (options: {
  scope: WorkGraphClientScope;
  transport: WorkGraphClientTransport;
  enabled?: boolean;
  /** Omitted or 1 keeps the exact v1 request; 2 asks for the activity layer. */
  schemaVersion?: 1 | 2;
  /** Required with schemaVersion 2. */
  window?: WorkGraphQueryWindow;
}) => UseWorkGraphResult;
