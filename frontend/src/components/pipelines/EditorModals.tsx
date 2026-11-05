import { ConfirmDialog } from '@connorhoehn/ui-components/shared';
import VersionDiffModal from './versions/VersionDiffModal';
import SimulatorPanel from './dev/SimulatorPanel';
import type { PipelineDefinition } from '../../types/pipeline';

export interface EditorModalsProps {
  definitionName: string;

  deleteConfirmOpen: boolean;
  onDeleteClose: () => void;
  onDeleteConfirm: () => void;

  clearRunsConfirmOpen: boolean;
  onClearRunsClose: () => void;
  onClearRunsConfirm: () => void;

  versionDiffOpen: boolean;
  onVersionDiffClose: () => void;
  currentDef: PipelineDefinition;
  publishedDef: PipelineDefinition | null;
  onJumpToNode: (nodeId: string) => void;

  simPanelOpen: boolean;
  onSimPanelClose: () => void;
}

export default function EditorModals(props: EditorModalsProps) {
  const {
    definitionName,
    deleteConfirmOpen,
    onDeleteClose,
    onDeleteConfirm,
    clearRunsConfirmOpen,
    onClearRunsClose,
    onClearRunsConfirm,
    versionDiffOpen,
    onVersionDiffClose,
    currentDef,
    publishedDef,
    onJumpToNode,
    simPanelOpen,
    onSimPanelClose,
  } = props;

  return (
    <>
      <ConfirmDialog
        open={deleteConfirmOpen}
        onCancel={onDeleteClose}
        onConfirm={onDeleteConfirm}
        title="Delete pipeline?"
        body={`"${definitionName}" will be permanently removed. Run history for this pipeline will also be lost.`}
        confirmLabel="Delete"
        tone="destructive"
      />

      <ConfirmDialog
        open={clearRunsConfirmOpen}
        onCancel={onClearRunsClose}
        onConfirm={onClearRunsConfirm}
        title="Clear run history?"
        body={`All stored run history for "${definitionName}" will be permanently removed. This cannot be undone.`}
        confirmLabel="Clear history"
        tone="destructive"
      />

      <VersionDiffModal
        open={versionDiffOpen}
        onClose={onVersionDiffClose}
        currentDef={currentDef}
        publishedDef={publishedDef}
        onJumpToNode={onJumpToNode}
      />

      <SimulatorPanel
        open={simPanelOpen}
        onClose={onSimPanelClose}
      />
    </>
  );
}
