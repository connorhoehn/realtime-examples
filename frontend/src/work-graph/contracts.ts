import type { ComponentType } from 'react';
import type {
  CollaborationCapability,
  CollaborationRequest,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphSnapshot,
  WorkReference,
  WorkReferenceResolution,
  WorkReferenceTarget,
  WorkSourceStatus,
} from '@connorhoehn/realtime-modules/work-graph';
import type {
  ClientWorkGraphState,
  UseWorkGraphResult,
  WorkGraphClientScope,
  WorkGraphClientTransport,
  WorkGraphSocketRequest,
} from '@connorhoehn/realtime-modules/client';
import type {
  WorkGraphProps,
  WorkGraphSelection,
  WorkGraphViewport,
} from '@connorhoehn/ui-components/graph';

export type {
  ClientWorkGraphState,
  CollaborationRequest,
  UseWorkGraphResult,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphClientScope,
  WorkGraphClientTransport,
  WorkGraphSelection,
  WorkGraphSnapshot,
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

export type UseWorkGraphHook = (options: {
  scope: WorkGraphClientScope;
  transport: WorkGraphClientTransport;
  enabled?: boolean;
}) => UseWorkGraphResult;
