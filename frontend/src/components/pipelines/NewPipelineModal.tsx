// frontend/src/components/pipelines/NewPipelineModal.tsx
//
// One name field and a confirm button. "Start from blank" on the pipelines
// page opens it empty; "Rename…" in a row menu opens the same modal with the
// current name filled in — the two flows differ only in their title, their
// button and what the caller does with the name, so they share one component
// rather than two near-identical modals.

import { useEffect, useRef, useState } from 'react';
import { Button, Input, Modal } from '@connorhoehn/ui-components/shared';

export interface NewPipelineModalProps {
  open: boolean;
  onClose: () => void;
  /** Called with the trimmed, non-empty name. */
  onCreate: (name: string) => void;
  /** "Create new pipeline" by default. */
  title?: string;
  /** "Create pipeline" by default. */
  submitLabel?: string;
  /** Pre-filled name (the rename flow). Empty for a new pipeline. */
  initialName?: string;
  /** Test-id prefix: `new-pipeline` → `new-pipeline-name`, `-confirm`, `-cancel`. */
  testIdPrefix?: string;
}

export default function NewPipelineModal({
  open,
  onClose,
  onCreate,
  title = 'Create new pipeline',
  submitLabel = 'Create pipeline',
  initialName = '',
  testIdPrefix = 'new-pipeline',
}: NewPipelineModalProps) {
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
    }
  }, [open, initialName]);

  const trimmed = name.trim();
  const canSubmit = trimmed.length > 0 && trimmed !== initialName.trim();
  const handleSubmit = () => { if (canSubmit) onCreate(trimmed); };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      maxWidth={440}
      footer={
        <>
          <Button data-testid={`${testIdPrefix}-cancel`} variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-testid={`${testIdPrefix}-confirm`}
            variant="primary"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            {submitLabel}
          </Button>
        </>
      }
    >
      <label
        htmlFor={`${testIdPrefix}-name-input`}
        className="mb-1.5 block text-sm font-semibold text-text-secondary"
      >
        Name
      </label>
      <Input
        ref={inputRef}
        id={`${testIdPrefix}-name-input`}
        data-testid={`${testIdPrefix}-name`}
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') handleSubmit(); }}
        placeholder="e.g. Invoice summarizer"
        className="w-full"
      />
    </Modal>
  );
}
