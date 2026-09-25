// frontend/src/components/doc-editor/canvas/CommentReplyField.tsx
//
// A margin card's reply box (WS-J lane B): the library `CommentReplyComposer`
// bound to this app's push-to-talk. Dictation is the header Transcribe's own
// capture (`useTranscribeControl` → realtime-modules `useVoiceCapture`, same
// health check and error toasts), with its sink pointed at THIS field: the
// words land at the caret instead of becoming a new comment.
//
// Mounted only while a reply box is open, so a page of cards holds one
// capture hook at most.

import { useCallback, useEffect, useRef } from 'react';
import {
  CommentReplyComposer,
  type CommentReplyComposerHandle,
  type CommentReplyComposerProps,
  type CommentReplyDictation,
} from '@connorhoehn/ui-components/doc-editor';
import { useTranscribeControl } from '../../../hooks/useTranscribeControl';

/** The library's mention entry (not exported by name). */
export type MentionUser = CommentReplyComposerProps['mentionUsers'][number];

export interface CommentReplyFieldProps {
  mentionUsers: MentionUser[];
  submit: (text: string) => void;
  close: () => void;
  onResolve?: () => void;
  onAskAgent?: (instruction: string) => void;
  onAssign?: (user: MentionUser) => void;
  /** `dock`: the page composer's Reply mode (library `variant="dock"`). Default `card`. */
  variant?: 'card' | 'dock';
  placeholder?: string;
  'data-testid'?: string;
}

export function CommentReplyField({ mentionUsers, submit, close, onResolve, onAskAgent, onAssign, variant, placeholder, 'data-testid': testId }: CommentReplyFieldProps) {
  const composerRef = useRef<CommentReplyComposerHandle | null>(null);
  const onText = useCallback((text: string) => composerRef.current?.insertText(text), []);
  const transcribe = useTranscribeControl({ onText });

  // The box opens focused, like the textarea it replaces.
  useEffect(() => {
    const id = requestAnimationFrame(() => composerRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  // A reply box closed mid-utterance must not leave the microphone open.
  const stopRef = useRef(transcribe.stop);
  stopRef.current = transcribe.stop;
  useEffect(() => () => stopRef.current(), []);

  const dictation: CommentReplyDictation = {
    state: transcribe.state,
    micActive: transcribe.micActive,
    ...(!transcribe.connected && transcribe.supported ? { unavailableReason: 'Dictation needs you signed in and connected' } : {}),
    start: transcribe.start,
    stop: transcribe.stop,
  };

  return (
    <CommentReplyComposer
      ref={composerRef}
      mentionUsers={mentionUsers}
      onReply={(text) => { submit(text); }}
      {...(onResolve ? { onResolve: () => { onResolve(); close(); } } : {})}
      {...(onAskAgent ? { onAskAgent: (instruction: string) => { onAskAgent(instruction); close(); } } : {})}
      {...(onAssign ? { onAssign: (user: MentionUser) => { onAssign(user); close(); } } : {})}
      onCancel={close}
      dictation={dictation}
      {...(variant ? { variant } : {})}
      {...(placeholder ? { placeholder } : {})}
      {...(testId ? { 'data-testid': testId } : {})}
    />
  );
}

export default CommentReplyField;
