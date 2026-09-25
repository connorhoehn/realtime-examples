// test/caption-relay.test.js
/**
 * Caption relay with N gateway replicas: every replica pattern-subscribes
 * `captions:*`, so every replica hears every line. The relay must hand a
 * line to its own replica's sockets only; a cluster-wide send would deliver
 * each line N times to every subscriber (document calls lane C, 2026-09-24).
 *
 * The fake cluster below models the real router: `sendToChannel` reaches
 * subscribers on EVERY node (Redis fan-out), `broadcastToLocalChannel` only
 * this node's.
 */

'use strict';

const { start, captionWsChannel } = require('../src/caption-relay');

function makeRedisBus() {
  const listeners = [];
  return {
    publish(channel, message) { for (const l of listeners) l(message, channel); },
    factory() {
      return {
        on() {},
        async connect() {},
        async pSubscribe(_pattern, handler) { listeners.push(handler); },
        async pUnsubscribe() {},
        async quit() {},
      };
    },
  };
}

function makeCluster(nodeCount) {
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    const node = { id: `node-${i}`, subs: new Map(), received: [] };
    node.router = {
      broadcastToLocalChannel(channel, frame) {
        for (const client of node.subs.get(channel) ?? []) node.received.push({ client, frame });
        return (node.subs.get(channel) ?? []).length;
      },
      sendToChannel(channel, frame) {
        for (const n of nodes) n.router.broadcastToLocalChannel(channel, frame);
      },
    };
    nodes.push(node);
  }
  return nodes;
}

const ARN = 'arn:aws:ivs:us-east-1:123456789012:channel/abcDEF123456';
const quiet = { info() {}, warn() {} };

describe('caption-relay across replicas', () => {
  it.each([1, 2, 3])('delivers each line exactly once per subscriber with %i replica(s)', async (n) => {
    const bus = makeRedisBus();
    const nodes = makeCluster(n);
    const wsChannel = captionWsChannel(ARN);
    // One subscriber on every replica.
    nodes.forEach((node, i) => node.subs.set(wsChannel, [`client-${i}`]));
    const relays = await Promise.all(nodes.map((node) => start({
      messageRouter: node.router, logger: quiet, _redisFactory: bus.factory,
    })));

    bus.publish(`captions:${ARN}`, JSON.stringify({ text: 'hello', speaker: 'alice' }));
    bus.publish(`captions:${ARN}`, JSON.stringify({ text: 'world', speaker: 'alice' }));

    for (const node of nodes) {
      expect(node.received.map((r) => r.frame.data.text)).toEqual(['hello', 'world']);
      expect(node.received[0].frame).toMatchObject({ type: 'caption', channel: wsChannel });
    }
    await Promise.all(relays.map((r) => r.stop()));
  });

  it('does not reach sockets subscribed to another call', async () => {
    const bus = makeRedisBus();
    const [node] = makeCluster(1);
    node.subs.set(captionWsChannel('arn:other'), ['client-x']);
    await start({ messageRouter: node.router, logger: quiet, _redisFactory: bus.factory });
    bus.publish(`captions:${ARN}`, JSON.stringify({ text: 'hi' }));
    expect(node.received).toEqual([]);
  });

  it('drops a malformed line without throwing', async () => {
    const bus = makeRedisBus();
    const [node] = makeCluster(1);
    node.subs.set(captionWsChannel(ARN), ['c']);
    await start({ messageRouter: node.router, logger: quiet, _redisFactory: bus.factory });
    expect(() => bus.publish(`captions:${ARN}`, '{not json')).not.toThrow();
    expect(node.received).toEqual([]);
  });

  it('refuses a router without local delivery', async () => {
    await expect(start({ messageRouter: { sendToChannel() {} }, logger: quiet, _redisFactory: makeRedisBus().factory }))
      .rejects.toThrow(/broadcastToLocalChannel/);
  });
});
