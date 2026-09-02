// frontend/src/pages/DiagramBoardPage.tsx
//
// A diagram board: a collaborative Excalidraw canvas, a video call, and live
// transcription in ONE session.
//
// Route: /diagram/:diagramId  (defaults to `board-1`)
//
// ---------------------------------------------------------------------------
// One identifier ties the three together
// ---------------------------------------------------------------------------
// `diagramId` is the whole session key:
//
//   drawing   → CRDT channel  `doc:<diagramId>`   (snapshots, presence, authz)
//   call      → lobby name    `diagram:<diagramId>` (video sessions, bindings,
//                                                    recordings, transcript)
//
// Nothing new was invented for either — both are the identifiers those
// subsystems already key on, which is why the call's recording and transcript
// can be found again from the board and vice versa.
//
// ---------------------------------------------------------------------------
// Composition, not reimplementation
// ---------------------------------------------------------------------------
// The call is started with the app's existing hangout domain — one call to
// `openHangout` — so this page gets the real call widget with its Chat /
// People / Captions tabs, its recording indicator and its transcript pipeline
// without duplicating any of it. Live captions are armed by opening the
// Captions tab in that widget, exactly as they are in every other call.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { CollaborativeExcalidraw } from '@connorhoehn/ui-components/diagram';
import { ChannelHeader, Banner, Button } from '@connorhoehn/ui-components/shared';
import { useCanvasCapture } from '@connorhoehn/realtime-modules/client';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useFullBleedRoute } from '../components/AppLayout';
import { useHangoutDomainOptional } from '../providers/HangoutDomainProvider';
import { getGatewayConfig } from '../config/gateway';
import { identityToColor } from '../utils/identity';

const DEFAULT_DIAGRAM_ID = 'board-1';

/** Frames per second for the canvas capture. See useCanvasCapture on why 5. */
const CAPTURE_FPS = 5;

export function DiagramBoardPage() {
  const params = useParams();
  const diagramId = params.diagramId ?? DEFAULT_DIAGRAM_ID;

  // Take the whole frame: collapse the sidebar and drop the route padding, then
  // put both back on the way out. A board is an INFINITE canvas — unlike a
  // document (816px of paper) or a list (rows), it has no width it wants, so
  // 260px of channel list plus 2rem of padding each side is drawing surface the
  // user simply does not get.
  //
  // The toolbar is untouched by design: the operator asked for the canvas to
  // grow, not for the controls to go away, and a drawing surface with no tools
  // is a picture.
  //
  // The sidebar COLLAPSES rather than disappearing — the icon strip keeps its
  // expand control — so this is something the user can undo without leaving the
  // page.
  useFullBleedRoute();

  const { userId, displayName, idToken } = useIdentityContext();
  // Optional so a board rendered outside the app shell degrades to a
  // drawing-only surface instead of throwing the whole page away.
  const hangout = useHangoutDomainOptional();

  const boardRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const [captureOn, setCaptureOn] = useState(false);
  const [elementCount, setElementCount] = useState(0);

  // The lobby name IS the diagram id, prefixed. Everything the call subsystem
  // persists — the video session, the call/session binding, the recording and
  // its transcript — is keyed off this, so a recording can always be traced
  // back to the board it was drawn on.
  const lobbyName = `diagram:${diagramId}`;

  // ---- Canvas capture ----------------------------------------------------
  // NOT screen capture. Excalidraw paints two stacked canvases inside our own
  // DOM — a static scene layer and an interactive layer carrying selection
  // outlines and remote collaborator cursors. Capturing our own output needs
  // no permission prompt at all, and compositing both layers means the
  // recording shows the diagram AND who was pointing where.
  const captureSources = useCallback(() => {
    const host = boardRef.current;
    if (!host) return [];
    return Array.from(host.querySelectorAll('canvas')) as HTMLCanvasElement[];
  }, []);

  const { track, stream, capturing, error: captureError } = useCanvasCapture({
    sources: captureSources,
    fps: CAPTURE_FPS,
    enabled: captureOn,
  });

  // Attach the live stream to the preview so the indicator can never claim a
  // state the media does not actually have — what you see IS the track.
  useEffect(() => {
    const node = previewRef.current;
    if (node && node.srcObject !== stream) node.srcObject = stream;
  }, [stream, capturing]);

  const user = useMemo(
    () => ({
      userId,
      displayName,
      color: identityToColor(userId || displayName),
    }),
    [userId, displayName],
  );

  let wsUrl: string;
  try {
    wsUrl = getGatewayConfig().wsUrl;
  } catch {
    return <Banner variant="error">VITE_WS_URL is not set — cannot connect to gateway.</Banner>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ChannelHeader
        name={`Diagram — ${diagramId}`}
        description={`CRDT channel doc:${diagramId} · call lobby ${lobbyName} · ${elementCount} shapes`}
        online
      />

      <div className="flex items-center gap-2 border-b border-border bg-surface-panel px-4 py-2">
        <Button
          variant={hangout?.hangoutOpen ? 'secondary' : 'primary'}
          data-testid="diagram-start-call"
          onClick={() => hangout?.openHangout(lobbyName, [], [], false, false, 'room')}
          disabled={!hangout || hangout.hangoutOpen}
        >
          {hangout?.hangoutOpen ? 'Call in progress' : 'Start call on this board'}
        </Button>

        <Button
          variant={capturing ? 'danger' : 'secondary'}
          data-testid="diagram-toggle-capture"
          onClick={() => setCaptureOn((v) => !v)}
        >
          {capturing ? 'Stop capturing board' : 'Capture board as video'}
        </Button>

        {capturing && (
          // The indicator is rendered from `capturing`, which useCanvasCapture
          // derives from the track's own readyState. A UI that says "off" over
          // a live track is not reachable from here.
          <span
            data-testid="diagram-capture-indicator"
            className="inline-flex items-center gap-1.5 rounded-sm bg-danger-bg px-2 py-1 text-[11px] font-medium text-danger-fg"
          >
            ● CAPTURING · {CAPTURE_FPS} fps
          </span>
        )}

        {captureError && (
          <span className="text-[12px] text-danger-fg">{captureError}</span>
        )}
      </div>

      {captureError && (
        <Banner variant="error">Canvas capture failed: {captureError}</Banner>
      )}

      <div className="relative min-h-0 flex-1" ref={boardRef}>
        <CollaborativeExcalidraw
          gatewayUrl={wsUrl}
          diagramId={diagramId}
          authToken={idToken ?? ''}
          user={user}
          onSceneChange={setElementCount}
          className="h-full w-full"
        />

        {capturing && (
          <video
            ref={previewRef}
            data-testid="diagram-capture-preview"
            autoPlay
            muted
            playsInline
            className="pointer-events-none absolute bottom-3 right-3 z-10 w-48 rounded-md border border-border-emphasis bg-surface-inset shadow-md"
          />
        )}
      </div>

      <div className="border-t border-border bg-surface-panel px-4 py-2 text-[12px] text-neutral">
        Open this board in a second browser to draw together. Start the call to
        talk over it — captions arm from the Captions tab in the call widget, and
        the transcript is retained against lobby <code>{lobbyName}</code>.
        {track ? ` Canvas track live: ${track.label || 'canvas'}.` : ''}
      </div>
    </div>
  );
}

export default DiagramBoardPage;
