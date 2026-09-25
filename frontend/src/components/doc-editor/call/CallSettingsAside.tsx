// frontend/src/components/doc-editor/call/CallSettingsAside.tsx
//
// "Call settings" (mockups 03b and 04, SPEC §2.3–2.4): UI `CallSettingsDrawer`
// with `WrappedAudioVideoSettingsForm`, the effects pair and the captions
// toggle, once lane A publishes them. `Done` returns to whatever was open.

import { Drawer, EmptyState } from '@connorhoehn/ui-components';

export interface CallSettingsAsideProps {
  initialTab: 'audio-video' | 'effects' | 'captions';
  onDone: () => void;
}

export function CallSettingsAside({ onDone }: CallSettingsAsideProps) {
  return (
    <Drawer open docked onClose={onDone} title="Call settings" width={380} data-testid="call-settings-drawer">
      <EmptyState title="Settings are loading" body="Microphone, speakers, camera and effects show here." />
    </Drawer>
  );
}

export default CallSettingsAside;
