import React, { useMemo } from 'react';
import { colors } from '../../../constants/styles';
import type { NodeType, PipelineEdge, StepExecution } from '../../../types/pipeline';
import { StepThread } from './StepThread';

export interface StepTreeProps {
  steps: Record<string, StepExecution>;
  nodeDataMap: Record<string, { type: NodeType; data: Record<string, unknown> }>;
  edges?: PipelineEdge[];
  /** When provided, each step renders a "Retry from here" action. */
  onRetryFromStep?: (stepId: string) => void;
}

export interface StepTreeNode {
  stepId: string;
  step: StepExecution;
  branch?: string;
  children: StepTreeNode[];
}

export function StepTree({ steps, nodeDataMap, edges, onRetryFromStep }: StepTreeProps) {
  const tree = useMemo(() => {
    const sorted = Object.entries(steps).sort(([, a], [, b]) => {
      const aT = a.completedAt ? Date.parse(a.completedAt) - (a.durationMs ?? 0) : 0;
      const bT = b.completedAt ? Date.parse(b.completedAt) - (b.durationMs ?? 0) : 0;
      return aT - bT;
    });

    if (!edges || edges.length === 0) {
      return sorted.map(([stepId, step]) => ({
        stepId,
        step,
        children: [],
      }));
    }

    const baseNodeId = (key: string) => {
      const colonIdx = key.lastIndexOf(':');
      if (colonIdx > 0) {
        const suffix = key.slice(colonIdx + 1);
        if (/^\d+$/.test(suffix)) return key.slice(0, colonIdx);
      }
      return key;
    };

    const forkNodes = new Set<string>();
    for (const [id] of sorted) {
      const base = baseNodeId(id);
      if (nodeDataMap[base]?.type === 'fork') forkNodes.add(base);
    }

    const branchEdges: { forkId: string; branch: string; targetNodeId: string }[] = [];
    for (const edge of edges) {
      if (forkNodes.has(edge.source) && edge.sourceHandle.startsWith('branch-')) {
        branchEdges.push({ forkId: edge.source, branch: edge.sourceHandle, targetNodeId: edge.target });
      }
    }

    const claimed = new Set<string>();
    const forkChildren = new Map<string, StepTreeNode[]>();

    for (const { forkId, branch, targetNodeId } of branchEdges) {
      const forkKey = sorted.find(([id]) => baseNodeId(id) === forkId)?.[0] ?? forkId;
      if (!forkChildren.has(forkKey)) forkChildren.set(forkKey, []);

      const match = sorted.find(([id]) => baseNodeId(id) === targetNodeId && !claimed.has(id));
      if (!match) continue;

      const [stepId, step] = match;
      claimed.add(stepId);
      forkChildren.get(forkKey)!.push({ stepId, step, branch, children: [] });
    }

    const rootNodes: StepTreeNode[] = [];
    for (const [stepId, step] of sorted) {
      if (claimed.has(stepId)) continue;
      rootNodes.push({ stepId, step, children: [] });
    }

    for (const node of rootNodes) {
      const children = forkChildren.get(node.stepId);
      if (children) node.children = children;
    }

    return rootNodes;
  }, [steps, nodeDataMap, edges]);

  const resolveNode = (stepId: string) => {
    if (nodeDataMap[stepId]) return nodeDataMap[stepId];
    const colonIdx = stepId.lastIndexOf(':');
    if (colonIdx > 0 && /^\d+$/.test(stepId.slice(colonIdx + 1))) {
      return nodeDataMap[stepId.slice(0, colonIdx)];
    }
    return undefined;
  };

  return (
    <div style={{ position: 'relative' }}>
      {/* Thread line */}
      <div style={{
        position: 'absolute',
        left: 15,
        top: 24,
        bottom: 24,
        width: 2,
        background: colors.border,
        borderRadius: 1,
      }} />

      {tree.map((node, idx) => (
        <React.Fragment key={node.stepId}>
          <StepThread
            stepId={node.stepId}
            step={node.step}
            index={idx}
            nodeType={resolveNode(node.stepId)?.type ?? 'unknown'}
            nodeConfig={resolveNode(node.stepId)?.data}
            onRetryFromStep={onRetryFromStep}
          />
          {/* Nested branch children — grouped by branch */}
          {node.children.length > 0 && (() => {
            const branches = new Map<string, StepTreeNode[]>();
            for (const child of node.children) {
              const key = child.branch ?? 'default';
              if (!branches.has(key)) branches.set(key, []);
              branches.get(key)!.push(child);
            }
            let childCounter = idx + 1;
            return (
              <div style={{ marginLeft: 36, paddingLeft: 20, borderLeft: `2px dashed ${colors.border}`, marginBottom: 4 }}>
                {Array.from(branches.entries()).map(([branch, children], branchIdx) => (
                  <div key={branch}>
                    <div style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: colors.textTertiary,
                      textTransform: 'uppercase',
                      padding: '4px 0 2px',
                      marginTop: branchIdx === 0 ? 4 : 8,
                    }}>
                      {branch.replace('-', ' ')}
                    </div>
                    {children.map((child) => {
                      const thisIdx = childCounter++;
                      return (
                        <StepThread
                          key={child.stepId}
                          stepId={child.stepId}
                          step={child.step}
                          index={thisIdx}
                          nodeType={resolveNode(child.stepId)?.type ?? 'unknown'}
                          nodeConfig={resolveNode(child.stepId)?.data}
                          onRetryFromStep={onRetryFromStep}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })()}
        </React.Fragment>
      ))}
    </div>
  );
}
