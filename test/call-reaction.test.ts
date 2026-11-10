// test/call-reaction.test.ts
//
// call:reaction.recorded carries the SENDER's org (rm 0.99.0's onReaction
// `org`), mapped from the gateway auth context's `orgId`, so platform-api's
// call-reaction consumer files the row under the reaction's org rather than
// the reader's. The broadcast copy never carries it.

import { ReactionService } from '@connorhoehn/realtime-modules/reactions';
import { callReactionRecorded, reactionSender } from '../src/call/call-reaction';

const logger = { debug() {}, info() {}, warn() {}, error() {} };

function harness(contexts: Record<string, any>) {
  const broadcasts: any[] = [];
  const tapped: any[] = [];
  const router: any = {
    sendToLocalClient: () => {},
    sendToChannel: (channel: string, message: any) => { broadcasts.push({ channel, message }); return Promise.resolve(); },
    subscribeToChannel: () => Promise.resolve(),
    unsubscribeFromChannel: () => Promise.resolve(),
    checkChannel: () => true, // this harness is not about channel authorization
    getClientData: (clientId: string) => (contexts[clientId] ? { userContext: contexts[clientId] } : null),
  };
  const svc: any = new ReactionService({
    messageRouter: router,
    logger: logger as any,
    config: { resolveSender: reactionSender, onReaction: (r: any) => { tapped.push(r); } },
  });
  return { svc, broadcasts, tapped };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('reactionSender', () => {
  it("maps the gateway context's orgId to the library's org", () => {
    expect(reactionSender({ userId: 'u1', displayName: 'Ada', orgId: 'acme' } as any, {})).toEqual({ userId: 'u1', displayName: 'Ada', org: 'acme' });
  });
  it('omits org for an org-less context and falls back to name', () => {
    expect(reactionSender({ userId: 'u1', name: 'Ada', orgId: null } as any, {})).toEqual({ userId: 'u1', displayName: 'Ada' });
  });
  it('is null without a userId', () => {
    expect(reactionSender({ orgId: 'acme' } as any, {})).toBeNull();
  });
});

describe('callReactionRecorded', () => {
  const base = { id: 'r1', channel: 'call:standup', emoji: '👍', timestamp: '2026-09-29T00:00:00.000Z', userId: 'u1' };

  it('stamps orgId from the reaction (the sender), not from anything else', () => {
    expect(callReactionRecorded({ ...base, org: 'acme' })).toEqual({
      reactionId: 'r1', channel: 'call:standup', lobbyName: 'standup', userId: 'u1', emoji: '👍', at: base.timestamp, orgId: 'acme',
    });
  });
  it('leaves orgId out for an org-less sender', () => {
    expect(callReactionRecorded(base)).not.toHaveProperty('orgId');
  });
  it('prefers metadata.lobbyName and keeps displayName/effect when set', () => {
    expect(callReactionRecorded({ ...base, metadata: { lobbyName: 'Real Lobby' }, displayName: 'Ada', effect: 'burst' }))
      .toMatchObject({ lobbyName: 'Real Lobby', displayName: 'Ada', effect: 'burst' });
  });
  it('is null off call: channels', () => {
    expect(callReactionRecorded({ ...base, channel: 'room:x' })).toBeNull();
  });
});

describe('ReactionService wired as the gateway wires it', () => {
  it("files each reaction under its sender's org and never broadcasts it", async () => {
    const { svc, broadcasts, tapped } = harness({
      a: { userId: 'alice', displayName: 'Alice', orgId: 'org-a' },
      b: { userId: 'bob', displayName: 'Bob', orgId: 'org-b' },
    });
    await svc.handleSendReaction('a', { channel: 'call:standup', emoji: '👍' });
    await svc.handleSendReaction('b', { channel: 'call:standup', emoji: '🎉' });
    await flush();

    expect(tapped.map((r) => callReactionRecorded(r)).map((p) => [p?.userId, p?.orgId]))
      .toEqual([['alice', 'org-a'], ['bob', 'org-b']]);
    expect(tapped[0].displayName).toBe('Alice');
    expect(broadcasts).toHaveLength(2);
    for (const b of broadcasts) expect(JSON.stringify(b.message)).not.toContain('org-');
  });
});
