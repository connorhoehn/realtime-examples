// test/call-service-error-branches.test.js
//
// Pins uncovered error-catch branches in CallService:
//   - handleAction catch (lines 69-70) — handleCallEvent throws
//   - getStats() return value (line 231) — never called in other tests
//
// (Previously co-located with SocialService error-branch tests in
// social-call-error-branches.test.js; the social half moved to the
// @connorhoehn/realtime-modules/social library under Wave 2.)

'use strict';

const CallService = require('../src/services/call-service');

// ── helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeCallRouter() {
  return {
    sendToClient: jest.fn(),
    getClientsByUserId: jest.fn().mockReturnValue([]),
  };
}

// ── CallService — handleAction catch (lines 69-70) ──────────────────────────

describe('CallService — handleAction handler throws', () => {
  test('logs error and sends error frame when handleCallEvent rejects', async () => {
    const logger = makeLogger();
    const router = makeCallRouter();
    const svc = new CallService(router, logger);
    jest.spyOn(svc, 'handleCallEvent').mockRejectedValue(new Error('call dispatch failed'));

    await svc.handleAction('c1', 'invite', { callId: 'call-1', lobbyName: 'lobby-1' });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error handling call action invite for client c1'),
      expect.any(Error),
    );
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ type: 'error' }),
    );
  });
});

// ── CallService — getStats (line 231) ────────────────────────────────────────

describe('CallService — getStats', () => {
  test('returns { stateful: false }', () => {
    const svc = new CallService(makeCallRouter(), makeLogger());
    expect(svc.getStats()).toEqual({ stateful: false });
  });
});
