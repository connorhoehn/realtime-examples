// frontend/src/components/doc-editor/call/StartCallAside.tsx
//
// "Start a call" (mockup 01, SPEC §2.1) in the document's right column.
// Binds UI `StartCallDrawer` (lane A) to the people directory, the review
// documents and the device pre-check once it is published; until then the
// docked Drawer shell holds the place so the column, the toolbar and the head
// action can be driven end to end.

import { Drawer, EmptyState } from '@connorhoehn/ui-components';

export interface StartCallAsideProps {
  documentId: string;
  documentTitle: string;
  onClose: () => void;
}

export function StartCallAside({ onClose }: StartCallAsideProps) {
  return (
    <Drawer open docked onClose={onClose} title="Start a call" width={400} data-testid="start-call-drawer">
      <EmptyState title="Getting the call ready" body="The call controls load in a moment." />
    </Drawer>
  );
}

export default StartCallAside;
