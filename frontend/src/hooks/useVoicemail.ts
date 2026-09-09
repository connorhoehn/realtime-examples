// frontend/src/hooks/useVoicemail.ts
//
// The message you leave when nobody answers. Recording is ui-components'
// (`VoicemailRecorder`); this file is the wire: raw audio to platform-api with
// the call it belongs to in the query, and the authenticated URL a recipient
// plays it back from (`AuthedAudio`, because <audio src> cannot carry a bearer).

import { PLATFORM_API_URL } from '../utils/platformApi';

export interface SendVoicemailInput {
  toUserId: string;
  callId: string;
  lobbyName: string;
  durationMs: number;
  fromName?: string;
  blob: Blob;
  mimeType?: string;
}

export interface VoicemailReceipt { voicemailId: string; createdAt: string; durationMs: number; sizeBytes: number; mimeType: string }

export async function sendVoicemail(idToken: string, input: SendVoicemailInput): Promise<VoicemailReceipt> {
  const params = new URLSearchParams({
    toUserId: input.toUserId, callId: input.callId, lobbyName: input.lobbyName, durationMs: String(Math.round(input.durationMs)),
    ...(input.fromName ? { fromName: input.fromName } : {}),
  });
  const res = await fetch(`${PLATFORM_API_URL}/api/calls/voicemail?${params}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': (input.mimeType || input.blob.type || 'audio/webm').split(';')[0] },
    body: input.blob,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(body.error || body.message || `Could not send the voicemail (${res.status})`);
  }
  return (await res.json()) as VoicemailReceipt;
}

/** Where the recipient's player fetches the bytes from (bearer required). */
export function voicemailAudioUrl(voicemailId: string): string {
  return `${PLATFORM_API_URL}/api/calls/voicemail/${encodeURIComponent(voicemailId)}/audio`;
}

export async function markVoicemailListened(idToken: string, voicemailId: string): Promise<void> {
  await fetch(`${PLATFORM_API_URL}/api/calls/voicemail/${encodeURIComponent(voicemailId)}/listened`, {
    method: 'POST', headers: { Authorization: `Bearer ${idToken}` },
  }).catch(() => undefined);
}
