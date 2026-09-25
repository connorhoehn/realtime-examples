// frontend/src/components/doc-editor/call/DocumentCallAside.tsx
//
// The call side panel (mockup 06, SPEC §2.6): UI `DocumentCallPanel` bound to
// the controller — people, review documents, present, copy link — once lane A
// publishes it. It stays open across document navigation while the call lasts.

import { Drawer, EmptyState } from '@connorhoehn/ui-components';

export interface DocumentCallAsideProps {
  onClose: () => void;
}

export function DocumentCallAside({ onClose }: DocumentCallAsideProps) {
  return (
    <Drawer open docked onClose={onClose} title="Call" width={380} data-testid="document-call-panel">
      <EmptyState title="No call yet" body="Start a call from this document to see who is in it." />
    </Drawer>
  );
}

export default DocumentCallAside;
