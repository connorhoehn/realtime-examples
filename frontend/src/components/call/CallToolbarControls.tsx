// frontend/src/components/call/CallToolbarControls.tsx
//
// The consolidated right-hand toolbar controls: ONE Call button and ONE
// Transcribe button.
//
// Before this, the header carried `📞 Hangout` and `🎙️ Audio` — two buttons
// that opened the same lobby and differed by a single `audioOnly` boolean,
// with no way to call a specific person from the toolbar at all. That
// choice now lives inside the Call picker, where it belongs, next to the
// people you're choosing.
//
// Both buttons are ui-components <Button>s; the picker is an InlinePopover
// (not a modal — see CallPickerPopover). The anchor is a wrapping <span>
// because Button doesn't forward a ref.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@connorhoehn/ui-components/shared';
import { PhoneIcon, TranscribeIcon } from '@connorhoehn/ui-components/shared';
import { CallPickerPopover } from './CallPickerPopover';
import { matchToolbarShortcut, shortcutLabels } from './toolbarShortcuts';
import { useTranscribeControl } from '../../hooks/useTranscribeControl';
import { useDocumentCallOptional } from '../doc-editor/call/documentCallContext';

export interface CallToolbarControlsProps {
  /** True while the hangout overlay is up — the Call button is the way IN,
   *  so it has nothing to do once you're already in. Mid-call invites go
   *  through the call's own People tab. */
  inCall: boolean;
  inCallUserCalls: Map<string, { lobbyName: string; callId: string }>;
  onCallUser: (userId: string, displayName: string, audioOnly: boolean) => void;
  onCallUsers: (
    targets: Array<{ userId: string; displayName: string }>,
    audioOnly: boolean,
  ) => void;
  onOpenHangout: (audioOnly: boolean) => void;
}

export function CallToolbarControls({
  inCall,
  inCallUserCalls,
  onCallUser,
  onCallUsers,
  onOpenHangout,
}: CallToolbarControlsProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const transcribe = useTranscribeControl();
  const keys = useMemo(shortcutLabels, []);
  // On a document the button is about THAT document's call (SPEC §2.1 note):
  // `Start call` opens the start drawer, `In call` the call's side panel.
  // Anywhere else — or when a room/DM call holds the overlay — it is the
  // picker, as before.
  const documentCall = useDocumentCallOptional();
  const setToolbarAnchor = documentCall?.setToolbarAnchor;
  const setAnchor = useCallback((el: HTMLSpanElement | null) => {
    anchorRef.current = el;
    setToolbarAnchor?.(el);
  }, [setToolbarAnchor]);
  const inDocumentCall = documentCall?.inDocumentCall ?? false;
  const onDocumentAction = documentCall?.onToolbarAction;
  const pressCall = useCallback(() => {
    if (onDocumentAction?.()) { setPickerOpen(false); return; }
    setPickerOpen((v) => !v);
  }, [onDocumentAction]);

  const closePicker = useCallback(() => setPickerOpen(false), []);

  // A call in progress closes the picker rather than leaving it orphaned
  // over the overlay.
  useEffect(() => {
    if (inCall) setPickerOpen(false);
  }, [inCall]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const which = matchToolbarShortcut(e);
      if (!which) return;
      if (which === 'call') {
        if (inCall) return;
        e.preventDefault();
        pressCall();
        return;
      }
      e.preventDefault();
      transcribe.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inCall, transcribe, pressCall]);

  const callLabel = documentCall?.toolbarLabel ?? (inCall ? 'In call' : 'Call');
  const callTitle = inDocumentCall
    ? 'In a call — show the call panel'
    : inCall
      ? 'You’re in a call — use the call’s People tab to add someone'
      : `Start a call (${keys.call})`;

  // The title is the one place the button can be honest about WHY it won't
  // work, so it distinguishes "this browser can't" from "not connected right
  // now" rather than collapsing both into a disabled control.
  const transcribeTitle = !transcribe.supported
    ? 'This browser can’t capture audio'
    : transcribe.micActive
      ? `Stop transcribing (${keys.transcribe})`
      : transcribe.connected
        ? `Transcribe (${keys.transcribe})`
        : `Transcribe — not connected (${keys.transcribe})`;

  return (
    <>
      <span ref={setAnchor} className="inline-flex">
        <Button
          variant={pickerOpen ? 'secondary' : 'ghost'}
          size="sm"
          disabled={inCall && !inDocumentCall}
          onClick={pressCall}
          title={callTitle}
          aria-label={callTitle}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          data-testid="start-call-button"
        >
          <span className="inline-flex items-center gap-1.5">
            <PhoneIcon />
            <span>{callLabel}</span>
          </span>
        </Button>
      </span>

      <Button
        variant={transcribe.micActive ? 'secondary' : 'ghost'}
        size="sm"
        disabled={!transcribe.supported}
        onClick={transcribe.toggle}
        title={transcribeTitle}
        aria-label={transcribeTitle}
        aria-pressed={transcribe.micActive}
        data-testid="transcribe-button"
      >
        <span className="inline-flex items-center gap-1.5">
          <TranscribeIcon />
          <span>{transcribe.micActive ? 'Listening' : 'Transcribe'}</span>
        </span>
      </Button>

      <CallPickerPopover
        open={pickerOpen && !inCall}
        onClose={closePicker}
        trigger={anchorRef}
        inCallUserCalls={inCallUserCalls}
        onCallUser={onCallUser}
        onCallUsers={onCallUsers}
        onOpenHangout={onOpenHangout}
      />
    </>
  );
}

export default CallToolbarControls;
