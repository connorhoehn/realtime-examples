// frontend/src/components/hangout/HangoutRoomsSectionStub.tsx
//
// TEMPORARY STUB — replace with the real composite + client hook as soon as
// they land in @connorhoehn/ui-components/integrations/realtime-modules
// and @connorhoehn/realtime-modules/client/hangout-rooms.
//
// Intended replacement (other agents are shipping these in parallel):
//
//   import { HangoutRoomsSection } from
//     '@connorhoehn/ui-components/integrations/realtime-modules';
//   import { joinRoom as apiJoinRoom } from
//     '@connorhoehn/realtime-modules/client/hangout-rooms';
//
// Until those export, AppLayout consumes the stub re-exports below so the
// integration shape is already wired up — flipping the imports is a 2-line
// diff once upstream ships.
//
// This file is intentionally inert: the section renders nothing and the
// joinRoom API rejects so callers handle the error path. No styles, no
// network, no behavior beyond surfacing the shape the consumer expects.

import * as React from 'react';

// -----------------------------------------------------------------------------
// HangoutRoomsSection — placeholder composite
// -----------------------------------------------------------------------------

export interface HangoutRoomsSectionProps {
  /** Slug or participantId of the room the user is currently in, if any. */
  activeParticipantId: string | null;
  /** Invoked when the user clicks a room row to join it. */
  onJoinRoom: (slug: string) => void | Promise<void>;
}

export function HangoutRoomsSection(_props: HangoutRoomsSectionProps): React.ReactElement | null {
  // Stub renders nothing — the upstream composite will replace this with the
  // actual room list once @connorhoehn/ui-components/integrations/realtime-
  // modules exports HangoutRoomsSection.
  return null;
}

// -----------------------------------------------------------------------------
// joinRoom — placeholder client call
// -----------------------------------------------------------------------------

export interface JoinRoomContext {
  baseUrl: string;
  getAuthToken: () => string | null;
}

export interface JoinRoomResult {
  participantId: string;
  room: {
    slug: string;
    settings: {
      audioOnly: boolean;
    };
  };
}

/**
 * Stub — when the real client ships at
 *   @connorhoehn/realtime-modules/client/hangout-rooms
 * this function will mint a participant session via REST against the
 * platform-api room service. Until then it rejects so the caller's catch
 * branch (toast or console.warn) fires gracefully.
 */
export async function apiJoinRoom(
  _ctx: JoinRoomContext,
  _slug: string,
): Promise<JoinRoomResult> {
  throw new Error('apiJoinRoom: hangout-rooms client not yet available');
}
