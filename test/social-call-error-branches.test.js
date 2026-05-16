// test/social-call-error-branches.test.js
//
// Pins uncovered error-catch branches in SocialService and CallService:
//   SocialService:
//     - handleAction catch (lines 36-37) — handler throws
//     - handleDisconnect unsubscribeFromChannel throws (line 99)
//   CallService:
//     - handleAction catch (lines 69-70) — handleCallEvent throws
//     - getStats() return value (line 231) — never called in other tests

'use strict';

const SocialService = require('../src/services/social-service');
const CallService   = require('../src/services/call-service');

// ── helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeSocialRouter({ unsubImpl } = {}) {
  return {
    sendToClient: jest.fn(),
    subscribeToChannel: jest.fn().mockResolvedValue(undefined),
    unsubscribeFromChannel: unsubImpl ?? jest.fn().mockResolvedValue(undefined),
  };
}

function makeCallRouter() {
  return {
    sendToClient: jest.fn(),
    getClientsByUserId: jest.fn().mockReturnValue([]),
  };
}

// ── SocialService — handleAction catch (lines 36-37) ────────────────────────

describe('SocialService — handleAction handler throws', () => {
  test('logs error and sends error frame when handleSubscribe rejects', async () => {
    const logger = makeLogger();
    const router = makeSocialRouter();
    const svc = new SocialService(router, logger);
    jest.spyOn(svc, 'handleSubscribe').mockRejectedValue(new Error('unexpected boom'));

    await svc.handleAction('c1', 'subscribe', { channelId: 'social:feed:u1' });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error handling social action subscribe for client c1'),
      expect.any(Error),
    );
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ type: 'error' }),
    );
  });
});

// ── SocialService — handleDisconnect unsubscribeFromChannel throws (line 99)

describe('SocialService — handleDisconnect unsubscribe error', () => {
  test('logs error per failing channel but does not throw', async () => {
    const logger = makeLogger();
    const router = makeSocialRouter({
      unsubImpl: jest.fn().mockRejectedValue(new Error('channel gone')),
    });
    const svc = new SocialService(router, logger);

    // Pre-seed two channel subscriptions
    svc.clientChannels.set('c1', new Set(['social:feed:u1', 'social:room:r1']));

    await expect(svc.handleDisconnect('c1')).resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error unsubscribing client c1 from social channel'),
      expect.any(Error),
    );
  });
});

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
