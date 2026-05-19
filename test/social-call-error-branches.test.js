// test/social-call-error-branches.test.js
//
// Pins uncovered error-catch branches in SocialService:
//   - handleAction catch (lines 36-37) — handler throws
//   - handleDisconnect unsubscribeFromChannel throws (line 99)
//
// CallService error-branch coverage was removed from this file when the
// gateway swapped to `@connorhoehn/realtime-modules/call` (Wave 2). The
// library now owns those tests in realtime-modules/test/CallService.test.ts.

'use strict';

const SocialService = require('../src/services/social-service');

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
