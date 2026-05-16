// test/lambda-message-review-handler.test.js
//
// Covers all branches in src/lambda/message-review-handler.ts:
//   - checkForProfanity true  → DENY + Reason attribute
//   - checkForProfanity false → ALLOW + Redis publish
//   - Attributes.channel absent   → defaults to 'general'
//   - Attributes.clientId absent  → falls back to Sender.UserId
//   - getRedisClient singleton    → createClient called once across invocations
//   - Redis publish throws        → catch fail-open (ALLOW)

'use strict';

jest.mock('redis', () => ({
  createClient: jest.fn(),
}));

const redis = require('redis');
const { handler, _resetClient } = require('../src/lambda/message-review-handler');

let mockConnect;
let mockPublish;

beforeEach(() => {
  _resetClient();
  mockConnect = jest.fn().mockResolvedValue(undefined);
  mockPublish = jest.fn().mockResolvedValue(1);
  redis.createClient.mockClear();
  redis.createClient.mockReturnValue({ connect: mockConnect, publish: mockPublish });
});

const baseEvent = {
  Content: 'Hello world',
  MessageId: 'msg-1',
  Sender: { UserId: 'user-42' },
  RoomArn: 'arn:aws:ivschat:us-east-1:123456:room/test',
  Attributes: { channel: 'main', clientId: 'client-7' },
};

// ── profanity → DENY ────────────────────────────────────────────────────────

describe('handler — profanity check', () => {
  test('returns DENY when Content contains "spam"', async () => {
    const result = await handler({ ...baseEvent, Content: 'This is spam content' });
    expect(result.ReviewResult).toBe('DENY');
    expect(result.Attributes.Reason).toMatch(/inappropriate/);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  test('returns DENY for "profanity-example" keyword regardless of case', async () => {
    const result = await handler({ ...baseEvent, Content: 'PROFANITY-EXAMPLE is here' });
    expect(result.ReviewResult).toBe('DENY');
  });
});

// ── clean message → ALLOW + publish ─────────────────────────────────────────

describe('handler — allow and publish', () => {
  test('returns ALLOW and publishes to the correct Redis channel', async () => {
    const result = await handler(baseEvent);
    expect(result.ReviewResult).toBe('ALLOW');
    expect(result.Content).toBe('Hello world');
    expect(redis.createClient).toHaveBeenCalledTimes(1);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    const [channel, payload] = mockPublish.mock.calls[0];
    expect(channel).toBe('websocket:route:main');
    const msg = JSON.parse(payload);
    expect(msg.type).toBe('chat');
    expect(msg.action).toBe('message');
    expect(msg.message.id).toBe('msg-1');
    expect(msg.message.clientId).toBe('client-7');
    expect(msg.message.message).toBe('Hello world');
  });

  test('defaults channel to "general" when Attributes.channel is absent', async () => {
    await handler({ ...baseEvent, Attributes: { clientId: 'client-7' } });
    const [channel] = mockPublish.mock.calls[0];
    expect(channel).toBe('websocket:route:general');
  });

  test('falls back to Sender.UserId when Attributes.clientId is absent', async () => {
    await handler({ ...baseEvent, Attributes: { channel: 'main' } });
    const [, payload] = mockPublish.mock.calls[0];
    expect(JSON.parse(payload).message.clientId).toBe('user-42');
  });
});

// ── Redis client singleton ───────────────────────────────────────────────────

describe('getRedisClient — singleton', () => {
  test('createClient and connect called once across two handler invocations', async () => {
    await handler(baseEvent);
    await handler(baseEvent);
    expect(redis.createClient).toHaveBeenCalledTimes(1);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(2);
  });
});

// ── error → fail-open ────────────────────────────────────────────────────────

describe('handler — error fail-open', () => {
  test('returns ALLOW when Redis publish throws', async () => {
    mockPublish.mockRejectedValueOnce(new Error('Redis unavailable'));
    const result = await handler(baseEvent);
    expect(result.ReviewResult).toBe('ALLOW');
    expect(result.Content).toBe('Hello world');
  });
});
