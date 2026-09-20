import type {
  WorkGraphCapability,
  WorkGraphComponent,
  WorkGraphSelection,
  WorkGraphViewport,
} from './contracts';
import { useActiveWorkGraph } from './useActiveWorkGraph';

export interface WorkGraphViewProps {
  component: WorkGraphComponent;
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
  className?: string;
  day?: string;
  timezone?: string;
  onSelectionChange(selection: WorkGraphSelection): void;
  onViewportChange(viewport: WorkGraphViewport): void;
  onOpen?(selection: Exclude<WorkGraphSelection, null>): void;
  onReference?(selection: Exclude<WorkGraphSelection, null>): void;
  onRequestCollaboration?(
    selection: Exclude<WorkGraphSelection, null>,
    capability: WorkGraphCapability,
  ): void;
}

/** The same controlled body is used in chat split and full-page routes. */
export function WorkGraphView({ component: Component, ...props }: WorkGraphViewProps) {
  const result = useActiveWorkGraph();
  const nodes = Object.values(result.graph.nodes);
  const edges = Object.values(result.graph.edges);
  const sources = Object.values(result.graph.sources);
  const state = result.status === 'error'
    ? 'error'
    : result.status === 'loading' || result.status === 'idle'
      ? 'loading'
      : nodes.length === 0
        ? 'empty'
        : result.status === 'partial'
          ? 'partial'
          : 'ready';

  return (
    <Component
      nodes={nodes}
      edges={edges}
      sources={sources}
      state={state}
      errorMessage={result.error ? 'Shared work is unavailable.' : undefined}
      onRetry={result.retry}
      {...props}
    />
  );
}

export const WorkGraphFullPageView = WorkGraphView;
