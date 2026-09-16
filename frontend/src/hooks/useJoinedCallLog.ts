// frontend/src/hooks/useJoinedCallLog.ts
//
// Puts a call you WALKED INTO in the call log.
//
// `useCallLogReporter` fills the log from `call` frames, which only the ring
// path emits: HangoutSession short-circuits its `invite` broadcast for room
// mode and for any joiner, so entering a room from the conversation rail, or
// dropping into a hangout already in progress, sent nothing the reporter could
// overhear and left no row at all. Teams lists the meetings you attended next
// to the people you rang; so does this.
//
// A place reports its own attendance because nothing else can: there is no
// frame, and no second party whose tab would speak for us. The event is
// `joined`, which the server applies ONLY to the reporter's row — see
// participantsOf in CallLogRepository.
//
// Two reports per session and no more:
//   • `joined` once the session is actually connected. Not at mount: "I was in
//     this call" has to mean the media came up, and the mount-time optimism
//     that is right for ringing somebody (start their phone early) would write
//     an attended row for a call that never opened a camera.
//   • `ended` when the session goes away, which is what gives the row its
//     length. Room sessions never broadcast `ended` — the overlay's hang-up
//     path skips it for rooms deliberately — so this is the only reporter.

import { useEffect, useRef } from 'react';
import { isPlaceLobby, reportCallEvent } from './useCallLog';

export interface UseJoinedCallLogOptions {
  idToken: string | null;
  /** This person, as the gateway knows them. */
  userId: string | null;
  displayName?: string;
  /** The overlay session's own id — stable for the life of one open call. */
  callId: string;
  lobbyName: string;
  audioOnly?: boolean;
  /** The session has negotiated media and is really in the call. */
  isJoined: boolean;
}

export function useJoinedCallLog({
  idToken,
  userId,
  displayName,
  callId,
  lobbyName,
  audioOnly = false,
  isJoined,
}: UseJoinedCallLogOptions): void {
  // Every field the reports need, read at fire time rather than captured, so
  // the effect below depends only on "am I in this call".
  const args = useRef({ idToken, userId, displayName, callId, lobbyName, audioOnly });
  useEffect(() => { args.current = { idToken, userId, displayName, callId, lobbyName, audioOnly }; });

  // Guards the `ended` report: without it, unmounting a session that never
  // reported a join would write an `ended` for a row that does not exist,
  // which the reducer would happily create as a zero-length missed call.
  const reported = useRef(false);

  useEffect(() => {
    if (!isJoined) return;
    const { idToken: token, userId: me, displayName: name, callId: id, lobbyName: lobby, audioOnly: audio } = args.current;
    // A `dm:` lobby is a call between people and the ring frames already
    // report it from both ends. Reporting a join there too would overwrite a
    // perfectly good `incoming` row with `joined` the moment the callee
    // picked up.
    if (!token || !me || !isPlaceLobby(lobby)) return;
    reported.current = true;
    void reportCallEvent(token, {
      callId: id,
      action: 'joined',
      callerId: me,
      ...(name ? { callerName: name } : {}),
      // A place is not a person. The room's occupants are not "who I called",
      // they are whoever happened to be standing there when I arrived, and
      // recording that snapshot would both go stale and — because the server
      // fans a row out to every target — forge history in their logs.
      targetUserIds: [],
      lobbyName: lobby,
      audioOnly: audio,
      at: new Date().toISOString(),
    });

    return () => {
      if (!reported.current) return;
      reported.current = false;
      const { idToken: t, userId: who, callId: cid, lobbyName: lb } = args.current;
      if (!t || !who) return;
      void reportCallEvent(t, {
        callId: cid,
        action: 'ended',
        callerId: who,
        targetUserIds: [],
        lobbyName: lb,
        at: new Date().toISOString(),
      });
    };
  }, [isJoined]);
}

export default useJoinedCallLog;
