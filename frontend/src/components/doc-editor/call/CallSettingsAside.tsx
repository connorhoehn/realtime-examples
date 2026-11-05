// frontend/src/components/doc-editor/call/CallSettingsAside.tsx
//
// "Call settings" (mockups 03b and 04, SPEC §2.3–2.4) in the right column:
// UI `CallSettingsDrawer` with
//   - Audio & video: `WrappedAudioVideoSettingsForm` over RM `useMediaDevices`
//     + `useAudioVideoSettings` (applies immediately; `Done` closes),
//   - Effects: the shared media-effects engine through
//     `WrappedMediaEffectsPreviewPanel` (surface variant; the drawer owns the
//     "2 changes · Cancel · Apply" footer),
//   - Captions: `CallCaptionsSettings`.
// `Done` returns to whatever was open before (the controller's reducer).

import { useEffect, useMemo, useState } from 'react';
import { meterLevel } from './documentCallModel';
import { CallCaptionsSettings, CallSettingsDrawer } from '@connorhoehn/ui-components/video';
import {
  WrappedAudioVideoSettingsForm,
  WrappedMediaEffectsPreviewPanel,
  mediaEffectsChangeCount,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { EmptyState } from '@connorhoehn/ui-components/shared';
import { useMediaEffectsContextOptional } from '../../../contexts/MediaEffectsContext';
import { useDocumentCallOptional } from './documentCallContext';

export interface CallSettingsAsideProps {
  initialTab: 'audio-video' | 'effects' | 'captions';
  onDone: () => void;
}

export function CallSettingsAside({ initialTab, onDone }: CallSettingsAsideProps) {
  const ctx = useDocumentCallOptional();
  const effects = useMediaEffectsContextOptional();
  const [tab, setTab] = useState(initialTab);
  const [captionsOn, setCaptionsOn] = useState(false);
  // Cancel/Apply end the preview while the Effects tab stays open; start the
  // next one once the draft has cleared, or the grids stay read-only (disabled).
  const draftOpen = effects?.draft != null;
  const beginPreview = effects?.beginPreview;
  useEffect(() => {
    if (tab === 'effects' && !draftOpen && beginPreview) beginPreview();
  }, [tab, draftOpen, beginPreview]);
  const av = ctx?.av;
  const avForMeter = useMemo(() => (av ? { ...av, micLevel: meterLevel(av.micLevel) } : null), [av]);
  if (!ctx || !avForMeter) return null;
  const cameraOn = ctx.inDocumentCall ? ctx.call.self.cameraOn : true;

  return (
    <CallSettingsDrawer
      open
      docked
      onClose={onDone}
      tab={tab}
      onTabChange={setTab}
      audioVideo={(
        <WrappedAudioVideoSettingsForm
          devices={ctx.devices}
          settings={avForMeter}
          cameraOn={cameraOn}
        />
      )}
      effects={effects ? (
        <WrappedMediaEffectsPreviewPanel
          open={tab === 'effects'}
          controller={effects}
          onClose={onDone}
          variant="surface"
          showFooter={false}
          // "+ Custom" (mockup 04): the tile opens its own picker; the chosen
          // image becomes the preview's background (applied on Apply).
          onSelectCustomBackground={(file) => {
            const url = URL.createObjectURL(file);
            effects.setBackgroundImageUrl(url);
            effects.setBackgroundMode('image');
          }}
        />
      ) : (
        <EmptyState title="Effects are not available" body="This browser cannot run camera effects." />
      )}
      captions={<CallCaptionsSettings enabled={captionsOn} onEnabledChange={setCaptionsOn} language="en" />}
      {...(effects ? {
        effectsFooter: {
          changeCount: mediaEffectsChangeCount(effects),
          onCancel: () => effects.cancelPreview(),
          onApply: () => effects.applyPreview(),
        },
      } : {})}
      data-testid="call-settings-drawer"
    />
  );
}

export default CallSettingsAside;
