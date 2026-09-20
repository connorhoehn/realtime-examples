import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { WorkGraphSelection, WorkGraphViewport, WorkReference } from './contracts';
import { DEFAULT_WORK_GRAPH_VIEWPORT } from './state';

interface StoredGraphView {
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
}

interface WorkGraphWorkspaceValue {
  view(scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView;
  updateSelection(scopeKey: string, selection: WorkGraphSelection): void;
  updateViewport(scopeKey: string, viewport: WorkGraphViewport): void;
  pendingReferences: WorkReference[];
  addReference(reference: WorkReference): void;
  clearReferences(): void;
}

const WorkGraphWorkspaceContext = createContext<WorkGraphWorkspaceValue | null>(null);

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

export function WorkGraphWorkspaceProvider({ children }: { children: ReactNode }) {
  const [views, setViews] = useState<Record<string, StoredGraphView>>({});
  const [pendingReferences, setPendingReferences] = useState<WorkReference[]>([]);

  const view = useCallback((scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView => (
    views[scopeKey] ?? { selection: initialSelection, viewport: DEFAULT_WORK_GRAPH_VIEWPORT }
  ), [views]);
  const updateSelection = useCallback((scopeKey: string, selection: WorkGraphSelection) => {
    setViews((current) => ({
      ...current,
      [scopeKey]: {
        selection,
        viewport: current[scopeKey]?.viewport ?? DEFAULT_WORK_GRAPH_VIEWPORT,
      },
    }));
  }, []);
  const updateViewport = useCallback((scopeKey: string, viewport: WorkGraphViewport) => {
    setViews((current) => ({
      ...current,
      [scopeKey]: {
        selection: current[scopeKey]?.selection ?? null,
        viewport,
      },
    }));
  }, []);
  const addReference = useCallback((reference: WorkReference) => {
    setPendingReferences((current) => current.some((item) => referenceKey(item) === referenceKey(reference))
      ? current
      : [...current, reference]);
  }, []);
  const clearReferences = useCallback(() => setPendingReferences([]), []);

  const value = useMemo<WorkGraphWorkspaceValue>(() => ({
    view,
    updateSelection,
    updateViewport,
    pendingReferences,
    addReference,
    clearReferences,
  }), [view, updateSelection, updateViewport, pendingReferences, addReference, clearReferences]);

  return <WorkGraphWorkspaceContext.Provider value={value}>{children}</WorkGraphWorkspaceContext.Provider>;
}

export function useWorkGraphWorkspace(): WorkGraphWorkspaceValue {
  const value = useContext(WorkGraphWorkspaceContext);
  if (!value) throw new Error('useWorkGraphWorkspace must be used inside WorkGraphWorkspaceProvider');
  return value;
}
