// test/multi-node/real-tcp-two-node.test.ts
//
// shape-2 (true cross-pod TCP gossip) — DC-level convergence + PeerMessaging
// round-trip test.
//
// ----------------------------------------------------------------------------
// Why this exists
// ----------------------------------------------------------------------------
// The existing two-node harness (test/multi-node/two-node-harness.ts) federates
// two gateway nodes over the *Redis pub/sub* fan-out path with the DC cluster
// substrate OFF. It deliberately never stands up a real distributed-core gossip
// transport, so the TCP listen/seed wiring that cluster-bootstrap's facade path
// adds for k8s shape-2 has no coverage.
//
// This test fills that gap at the DC layer — the same layer the facade path
// (`Cluster.create`) drives in production. It stands up TWO real
// `Cluster.create` nodes on localhost TCP ports, seeds node B at node A exactly
// the way `bootstrapViaFacade` feeds `transportConfig.seedNodes` from the Redis
// peer-register snapshot, and asserts:
//
//   1. gossip convergence — both nodes see a 2-member membership over TCP.
//   2. a PeerMessaging round-trip — node A `sendToPeer`s node B and B's
//      `onPeerMessage` handler fires with the payload. This is the exact
//      primitive the gateway's cross-node ownership routing rides on.
//
// The Redis peer register is STUBBED (an in-memory seed snapshot) so the test
// needs no live Redis — it isolates the DC transport + PeerMessaging contract
// the bootstrap depends on.
//
// ----------------------------------------------------------------------------
// Skip discipline
// ----------------------------------------------------------------------------
// If distributed-core doesn't export the `Cluster` facade with TCP transport
// support (older pin), the suite skips cleanly rather than red-failing — the
// bootstrap wiring is still correct, it's the test substrate that's absent.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const dc = require('distributed-core');

const Cluster: any = dc.Cluster;

// A free-ish localhost port pair. Picked high to dodge the gateway's 8080 and
// the conventional 7946 the prod default uses, so a stray local process can't
// collide. The OS may still reject; the test tolerates a single retry band.
const NODE_A_PORT = 17946;
const NODE_B_PORT = 17947;

const HAVE_TCP_CLUSTER =
  typeof Cluster === 'function' && typeof Cluster.create === 'function';

/**
 * Stubbed RedisPeerRegister.listPeers() snapshot. Mirrors the
 * `{ nodeId, addr }` PeerEntry shape the real register returns — the bootstrap
 * maps `.addr` straight into DC's `transport.seedNodes` (host:port strings).
 */
function stubbedSeedSnapshot(addr: string): Array<{ nodeId: string; addr: string }> {
  return [{ nodeId: 'node-a', addr }];
}

async function makeNode(opts: {
  nodeId: string;
  port: number;
  seedNodes: string[];
  // shape-2 k8s asymmetry: optional explicit bind host (defaults to the
  // announce host, the localhost-symmetric case). Pass '0.0.0.0' to mirror
  // the container shape where the listener binds all interfaces but advertises
  // a distinct routable address.
  bindHost?: string;
  announceHost?: string;
}): Promise<any> {
  const announceHost = opts.announceHost ?? '127.0.0.1';
  const cluster = await Cluster.create({
    nodeId: opts.nodeId,
    topic: `wsg-shape2-test-${opts.nodeId}`,
    pubsub: { type: 'memory' },
    transport: {
      type: 'tcp',
      // bindHost defaults to the announce host (localhost-symmetric). The
      // asymmetric test passes '0.0.0.0' to mirror the k8s container shape.
      address: opts.bindHost ?? announceHost,
      port: opts.port,
      // announceAddress mirrors the bootstrap's POD_IP wiring; on localhost
      // the announce host IS the bind host, so peers dial 127.0.0.1:<port>.
      announceAddress: announceHost,
      seedNodes: opts.seedNodes,
    },
    registry: { type: 'crdt', crdtOptions: { tombstoneTTLMs: 60_000 } },
    failureDetection: { heartbeatMs: 100, deadTimeoutMs: 1000, activeProbing: true },
  });
  await cluster.start();
  return cluster;
}

async function waitForMembers(cluster: any, expected: number, timeoutMs = 8000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let lastSize = 0;
  while (Date.now() < deadline) {
    try {
      const membership = cluster.clusterManager.getMembership();
      lastSize = membership && typeof membership.size === 'number'
        ? membership.size
        : (membership ? Array.from(membership).length : 0);
      if (lastSize >= expected) return lastSize;
    } catch {
      /* getMembership can throw transiently mid-join; keep polling */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return lastSize;
}

(HAVE_TCP_CLUSTER ? describe : describe.skip)(
  'shape-2: real TCP two-node cluster (DC layer)',
  () => {
    jest.setTimeout(30_000);

    let nodeA: any = null;
    let nodeB: any = null;

    afterEach(async () => {
      for (const n of [nodeB, nodeA]) {
        if (n) {
          try { await n.stop(); } catch { /* best-effort teardown */ }
        }
      }
      nodeA = null;
      nodeB = null;
    });

    it('converges over TCP gossip and round-trips a PeerMessaging message', async () => {
      // Node A — the seed. No seedNodes (it's node 0 in the bootstrap's mental
      // model: the first pod registers, later pods seed off it).
      nodeA = await makeNode({ nodeId: 'node-a', port: NODE_A_PORT, seedNodes: [] });

      // Node B — seeds off A's advertised addr, exactly as the bootstrap feeds
      // the Redis peer-register snapshot into transport.seedNodes.
      const seedSnapshot = stubbedSeedSnapshot(`127.0.0.1:${NODE_A_PORT}`);
      const seedNodes = seedSnapshot.map((p) => p.addr);
      nodeB = await makeNode({ nodeId: 'node-b', port: NODE_B_PORT, seedNodes });

      // (1) Convergence: both nodes should see each other (2-member view).
      const sizeB = await waitForMembers(nodeB, 2);
      const sizeA = await waitForMembers(nodeA, 2);
      expect(sizeB).toBeGreaterThanOrEqual(2);
      expect(sizeA).toBeGreaterThanOrEqual(2);

      // (2) PeerMessaging round-trip A -> B over the real TCP transport. This
      // is the primitive cross-node ownership routing rides on.
      const peerA = nodeA.peer;
      const peerB = nodeB.peer;
      expect(peerA).toBeTruthy();
      expect(peerB).toBeTruthy();

      const TOPIC = 'wsg.shape2.ping';
      const received: Array<{ from: string; payload: any }> = [];
      const got = new Promise<void>((resolve) => {
        peerB.onPeerMessage(TOPIC, (ctx: any) => {
          received.push({ from: ctx.from, payload: ctx.payload });
          resolve();
        });
      });

      await peerA.sendToPeer('node-b', TOPIC, { hello: 'from-a', n: 42 });

      await Promise.race([
        got,
        new Promise((_r, reject) =>
          setTimeout(() => reject(new Error('PeerMessaging round-trip timed out')), 8000),
        ),
      ]);

      expect(received).toHaveLength(1);
      expect(received[0].from).toBe('node-a');
      expect(received[0].payload).toEqual({ hello: 'from-a', n: 42 });
    });

    // -------------------------------------------------------------------------
    // shape-2 k8s bind/announce asymmetry (regression — DC v0.40.2)
    // -------------------------------------------------------------------------
    //
    // The convergence test above binds AND announces 127.0.0.1 — bind ===
    // announce, which hides the k8s defect. In production each pod binds
    // 0.0.0.0 (so sibling pods can reach the listener) but advertises its
    // POD_IP (a distinct routable address). If DC fails to propagate the
    // announced identity into the membership records — or leaks the wildcard
    // bind host `0.0.0.0` into them — peers learn `0.0.0.0:<port>` and dial
    // THEMSELVES, producing the permanent split-brain (`gossipPeers: 0`)
    // observed on EKS 2026-06-11.
    //
    // This is exactly the wiring `bootstrapViaFacade` drives:
    // `address = resolveClusterBindHost()` (0.0.0.0) +
    // `announceAddress = resolveClusterAnnounceHost()` (POD_IP). Here 127.0.0.1
    // is the localhost stand-in for the POD_IP. The test asserts BOTH
    // convergence AND that every membership record carries the announce
    // address — never the wildcard bind host.
    it('binds 0.0.0.0 + announces a distinct addr (k8s shape) — converges, records carry announce addr', async () => {
      nodeA = await makeNode({
        nodeId: 'node-a',
        port: NODE_A_PORT,
        seedNodes: [],
        bindHost: '0.0.0.0',
        announceHost: '127.0.0.1',
      });

      // Node B seeds off A's ANNOUNCED addr (what the Redis peer register holds)
      // — never the bind host.
      const seedSnapshot = stubbedSeedSnapshot(`127.0.0.1:${NODE_A_PORT}`);
      const seedNodes = seedSnapshot.map((p) => p.addr);
      nodeB = await makeNode({
        nodeId: 'node-b',
        port: NODE_B_PORT,
        seedNodes,
        bindHost: '0.0.0.0',
        announceHost: '127.0.0.1',
      });

      const sizeB = await waitForMembers(nodeB, 2);
      const sizeA = await waitForMembers(nodeA, 2);
      expect(sizeB).toBeGreaterThanOrEqual(2);
      expect(sizeA).toBeGreaterThanOrEqual(2);

      // Propagation contract: NO membership record may carry the wildcard bind
      // host `0.0.0.0` (a dial-to-self address under k8s) or an empty address.
      // Every peer must be dial-able at its announced address.
      for (const cluster of [nodeA, nodeB]) {
        const members = cluster.clusterManager.getMembership();
        for (const entry of Array.from(members.values()) as any[]) {
          const addr = entry?.metadata?.address;
          expect(addr).toBe('127.0.0.1');
          expect(addr).not.toBe('0.0.0.0');
          expect(addr).not.toBe('');
        }
      }
    });
  },
);

// Always-present guard so the file isn't an empty suite when DC lacks the
// TCP-capable Cluster facade (keeps jest from erroring on "no tests").
describe('shape-2 test harness preconditions', () => {
  it('reports whether the DC TCP cluster facade is available', () => {
    // Informational — never fails. Surfaces the skip reason in CI logs.
    expect(typeof HAVE_TCP_CLUSTER).toBe('boolean');
  });
});
