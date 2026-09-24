// frontend/src/hooks/useVideoCall.ts
//
// Manages the video call lifecycle: create session, join, leave.
// Persists activeCallSessionId in Y.js document meta so all editors
// see when a call is active.

import { useState, useCallback, useRef, useEffect } from 'react';
import type { DocumentMeta } from '../types/document';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { platformAuthHeaders } from '../api/platformAuth';

export interface UseVideoCallOptions {
  /**
   * Lobby identity — opaque string used by platform-api to dedupe joiners
   * onto the same SFU channel. For document-scoped calls this is the
   * documentId (legacy); for the global hangout overlay it's a stable
   * sentinel like 'global'; for 1:1 / room calls in future it'll be
   * `dm:userA-userB`, `room:abc`, etc. Pass as either `lobbyName` or
   * `documentId` — they're aliases for back-compat.
   */
  documentId: string;
  /**
   * When true, platform-api will return an existing active session for this
   * lobby (if its SFU channel is still alive) instead of creating a new one.
   * Set this for global/named-lobby semantics; leave undefined/false for
   * doc-scoped calls that use Y.js meta to coordinate.
   */
  findOrCreate?: boolean;
  idToken: string | null;
  /** Current document meta (from Y.js). */
  meta: DocumentMeta | null;
  /** Update document meta (writes to Y.js). */
  updateMeta: (partial: Partial<DocumentMeta>) => void;
  /** Send WebSocket message to gateway (for document list metadata sync). */
  sendMessage: (msg: Record<string, unknown>) => void;
  /** Display name for participant tracking. */
  displayName?: string;
}

export type CallState = 'idle' | 'creating' | 'joining' | 'active' | 'error';

/**
 * Wave 3 / ADR-002 — channel recording profile identifier.
 *
 * Canonical source of truth lives in @connorhoehn/event-catalog
 * (`RECORDING_PROFILES`); inlined here as a literal union so the
 * frontend bundle doesn't depend on the package directly. Keep this
 * list in sync with the registry on the next SHA bump.
 */
export type RecordingProfile = 'hangout' | 'broadcast' | 'dm' | 'none';

/**
 * platform-api's decision on whether this call records, made when the session
 * was created (POST /api/video/sessions → `recording`). `reason` is its closed
 * vocabulary: room-setting-on/off, dm-both-opted-in, dm-not-opted-in:<ids>,
 * default-on. Null until a session exists or when an older server sent none.
 */
export interface RecordingDecision {
  enabled: boolean;
  reason: string;
}

export interface UseVideoCallReturn {
  callState: CallState;
  /** Whether the session we made or joined records — see RecordingDecision. */
  recordingDecision: RecordingDecision | null;
  sessionId: string | null;
  stageToken: string | null;
  participantId: string | null;
  userId: string | null;
  error: string | null;
  /** Whether another user started a call (detected via Y.js meta). */
  hasActiveCall: boolean;
  /** Start a new call (creates session + joins).
   *
   *  Wave 3 / ADR-002 — preferred shape is `recordingProfile` (one of
   *  'hangout' | 'broadcast' | 'dm' | 'none'); the registry in
   *  @connorhoehn/event-catalog resolves it to {composePerPeer,
   *  transcribe, retention, destination}.
   *
   *  Legacy `transcribe: boolean` is accepted for one back-compat
   *  release window; platform-api maps `transcribe:true` →
   *  `recordingProfile: 'hangout'`. New callers should pass
   *  `recordingProfile` directly. */
  startCall: (options?: { recordingProfile?: RecordingProfile; transcribe?: boolean }) => Promise<void>;
  /** Join an existing call by sessionId. */
  joinCall: (sessionId: string) => Promise<void>;
  /** End/leave the call. */
  endCall: () => Promise<void>;
}

export function useVideoCall(options: UseVideoCallOptions): UseVideoCallReturn {
  const { documentId, findOrCreate, idToken, meta, updateMeta, sendMessage, displayName } = options;

  const [callState, setCallState] = useState<CallState>('idle');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [recordingDecision, setRecordingDecision] = useState<RecordingDecision | null>(null);
  const [stageToken, setStageToken] = useState<string | null>(null);
  const [participantId, setParticipantId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sessionIdRef = useRef(sessionId);
  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);
  const userIdRef = useRef(userId);
  useEffect(() => { userIdRef.current = userId; }, [userId]);
  const participantIdRef = useRef(participantId);
  useEffect(() => { participantIdRef.current = participantId; }, [participantId]);

  // Clean up call on tab close / reload. participantId is the per-tab key
  // platform-api uses to ref-count participants[]; without it, the /end
  // handler falls back to a userId-keyed removal that wipes ALL of this
  // user's tabs from participants[] and prematurely ends the session.
  useEffect(() => {
    const handleUnload = () => {
      const sid = sessionIdRef.current;
      if (sid) {
        // A keepalive fetch, not sendBeacon: a beacon cannot carry the bearer
        // `/end` needs since Loop 29c (NFR #175), and it outlives the page too.
        void fetch(`${PLATFORM_API_URL}/api/video/sessions/${sid}/end`, {
          method: 'POST',
          keepalive: true,
          headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            lobbyName: documentId,
            documentId, // back-compat
            participantId: participantIdRef.current,
            userId: userIdRef.current, // legacy fallback
          }),
        }).catch(() => { /* the stale-session reaper still ends it */ });
      }
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, [documentId]);

  // Detect if another user started a call via Y.js meta
  const activeCallFromMeta = meta?.activeCallSessionId || null;
  const hasActiveCall = !!activeCallFromMeta && !sessionId;

  // Use refs for values that change but shouldn't re-create callbacks
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    const token = idTokenRef.current;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }, []);

  const joinSession = useCallback(async (sid: string) => {
    setCallState('joining');
    setError(null);
    try {
      const res = await fetch(
        `${PLATFORM_API_URL}/api/video/sessions/${sid}/join`,
        {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({ lobbyName: documentId, documentId, displayName }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Join failed' }));
        const status = res.status;
        // If session doesn't exist on LVS (404/410), clear stale meta
        if (status === 404 || status === 410) {
          console.warn('[useVideoCall] Session', sid, 'no longer exists, clearing stale meta');
          updateMeta({ activeCallSessionId: '' });
          sendMessage({
            service: 'crdt', action: 'updateDocumentMeta', documentId,
            meta: { activeCallSessionId: '' },
          });
          throw new Error('This call has ended. The page has been updated.');
        }
        throw new Error((body as { error: string }).error);
      }
      const data = (await res.json()) as { token: string; participantId: string; userId: string };
      setSessionId(sid);
      setStageToken(data.token);
      setParticipantId(data.participantId);
      setUserId(data.userId);
      setCallState('active');
    } catch (err) {
      setError((err as Error).message);
      setCallState('error');
    }
  }, [documentId, displayName, getAuthHeaders, updateMeta, sendMessage]);

  const startCall = useCallback(async (options?: { recordingProfile?: RecordingProfile; transcribe?: boolean }) => {
    setCallState('creating');
    setError(null);
    try {
      // Create-or-find session on platform-api → SFU. findOrCreate=true makes
      // platform-api return any active session for this lobby instead of
      // minting a fresh channel, which is what lets two browsers (or one
      // browser refreshing) land in the same call.
      const createRes = await fetch(
        `${PLATFORM_API_URL}/api/video/sessions`,
        {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({
            lobbyName: documentId,
            documentId, // back-compat
            displayName,
            ...(findOrCreate ? { findOrCreate: true } : {}),
            // Wave 3 / ADR-002 — preferred path: send recordingProfile.
            // platform-api validates the string against the registry,
            // LVS resolves to {composePerPeer, transcribe, …} via the
            // shared event-catalog helper.
            //
            // Legacy `transcribe: true` is still honored: platform-api
            // maps it to recordingProfile='hangout'. New callers should
            // skip the boolean and pass recordingProfile directly.
            //
            // When neither is provided, the recordingConfiguration key
            // is omitted entirely and platform-api falls back to the
            // legacy default ({enabled:true, transcribe:false}, no
            // profile field).
            ...(options?.recordingProfile
              ? { recordingConfiguration: { enabled: true, recordingProfile: options.recordingProfile } }
              : options?.transcribe
                ? { recordingConfiguration: { enabled: true, transcribe: true } }
                : {}),
          }),
        },
      );
      if (!createRes.ok) {
        const body = await createRes.json().catch(() => ({ error: 'Create failed' }));
        throw new Error((body as { error: string }).error);
      }
      const createData = (await createRes.json()) as { sessionId: string; reused?: boolean; recording?: RecordingDecision | null };
      const newSessionId = createData.sessionId;
      setRecordingDecision(
        createData.recording && typeof createData.recording.enabled === 'boolean' ? createData.recording : null,
      );

      // Join FIRST — only persist activeCallSessionId after successful join
      // (prevents phantom calls if join fails due to permissions/network)
      await joinSession(newSessionId);

      // Only write meta after join succeeds (callState is now 'active').
      // Doc-scoped calls use this for Y.js coordination; global lobbies don't
      // have a meta to write into (updateMeta is a no-op there).
      updateMeta({ activeCallSessionId: newSessionId });
      sendMessage({
        service: 'crdt',
        action: 'updateDocumentMeta',
        documentId,
        meta: { activeCallSessionId: newSessionId },
      });
    } catch (err) {
      setError((err as Error).message);
      setCallState('error');
    }
  }, [documentId, findOrCreate, displayName, getAuthHeaders, updateMeta, sendMessage, joinSession]);

  const joinCall = useCallback(async (sid: string) => {
    await joinSession(sid);
  }, [joinSession]);

  const endCall = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (sid) {
      // Best-effort end session. Ref-counted on the server (D3): the SFU
      // channel stays alive if other participants are still in it.
      fetch(`${PLATFORM_API_URL}/api/video/sessions/${sid}/end`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          lobbyName: documentId,
          documentId, // back-compat
          participantId: participantIdRef.current,
          userId: userIdRef.current, // legacy fallback
        }),
      }).catch((err) => {
        console.error('[useVideoCall] Failed to end session on server:', err);
      });
    }

    // Clear Y.js meta
    updateMeta({ activeCallSessionId: '' });

    // Clear document list metadata
    sendMessage({
      service: 'crdt',
      action: 'updateDocumentMeta',
      documentId,
      meta: { activeCallSessionId: '' },
    });

    setSessionId(null);
    setRecordingDecision(null);
    setStageToken(null);
    setParticipantId(null);
    setUserId(null);
    setCallState('idle');
    setError(null);
  }, [documentId, getAuthHeaders, updateMeta, sendMessage]);

  return {
    callState,
    recordingDecision,
    sessionId,
    stageToken,
    participantId,
    userId,
    error,
    hasActiveCall,
    startCall,
    joinCall,
    endCall,
  };
}
