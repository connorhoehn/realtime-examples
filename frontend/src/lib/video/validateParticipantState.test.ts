// Covers the parsers extracted from HangoutOverlay in commit 58124e0.
// Each parser is the FE counterpart of the server-side
// ParticipantStateBroadcast / user-status='left' wire shape; if the server
// adds a field, both sides should be touched together — these tests are
// the canary that the contract drifted.

import { describe, it, expect } from 'vitest';
import { parseParticipantState, parseUserStatusLeft } from './validateParticipantState';

describe('parseParticipantState', () => {
  it('returns null for non-object input', () => {
    expect(parseParticipantState(null)).toBeNull();
    expect(parseParticipantState(undefined)).toBeNull();
    expect(parseParticipantState('string')).toBeNull();
    expect(parseParticipantState(42)).toBeNull();
  });

  it('returns null when participantId is missing or empty', () => {
    expect(parseParticipantState({})).toBeNull();
    expect(parseParticipantState({ participantId: '' })).toBeNull();
    expect(parseParticipantState({ participantId: 42 })).toBeNull();
  });

  it('parses a full envelope with all fields', () => {
    const out = parseParticipantState({
      participantId: 'p-1',
      callId: 'c-1',
      callerId: 'u-alice',
      lobbyName: 'room:lounge',
      displayName: 'Alice',
      screenSharing: true,
      cameraOn: false,
      audioOn: true,
    });
    expect(out).toEqual({
      participantId: 'p-1',
      callId: 'c-1',
      callerId: 'u-alice',
      lobbyName: 'room:lounge',
      displayName: 'Alice',
      screenSharing: true,
      cameraOn: false,
      audioOn: true,
    });
  });

  it('defaults cameraOn + audioOn to true when undefined (back-compat with pre-9482589 clients)', () => {
    const out = parseParticipantState({ participantId: 'p-2' });
    expect(out?.cameraOn).toBe(true);
    expect(out?.audioOn).toBe(true);
    expect(out?.screenSharing).toBe(false);
  });

  it('coerces non-true cameraOn/audioOn to false (only strict true counts)', () => {
    const out = parseParticipantState({
      participantId: 'p-3',
      cameraOn: 'yes',
      audioOn: 1,
      screenSharing: 'sure',
    });
    expect(out?.cameraOn).toBe(false);
    expect(out?.audioOn).toBe(false);
    expect(out?.screenSharing).toBe(false);
  });

  it('drops non-string optional fields silently', () => {
    const out = parseParticipantState({
      participantId: 'p-4',
      callerId: 42,
      lobbyName: { not: 'a string' },
      displayName: null,
    });
    expect(out?.callerId).toBeUndefined();
    expect(out?.lobbyName).toBeUndefined();
    expect(out?.displayName).toBeUndefined();
  });
});

describe('parseUserStatusLeft', () => {
  it('returns null when inCall is not strictly false', () => {
    expect(parseUserStatusLeft({ callerId: 'u-a', callId: 'c-1' })).toBeNull();
    expect(parseUserStatusLeft({ inCall: true, callerId: 'u-a', callId: 'c-1' })).toBeNull();
    expect(parseUserStatusLeft({ inCall: 'false', callerId: 'u-a', callId: 'c-1' })).toBeNull();
  });

  it('returns null when callerId or callId is missing', () => {
    expect(parseUserStatusLeft({ inCall: false, callerId: 'u-a' })).toBeNull();
    expect(parseUserStatusLeft({ inCall: false, callId: 'c-1' })).toBeNull();
    expect(parseUserStatusLeft({ inCall: false, callerId: '', callId: 'c-1' })).toBeNull();
  });

  it('parses a well-formed leave envelope', () => {
    expect(parseUserStatusLeft({
      inCall: false,
      callerId: 'u-alice',
      callId: 'c-99',
    })).toEqual({ callerId: 'u-alice', callId: 'c-99' });
  });

  it('returns null for non-object input', () => {
    expect(parseUserStatusLeft(null)).toBeNull();
    expect(parseUserStatusLeft('left')).toBeNull();
  });
});
