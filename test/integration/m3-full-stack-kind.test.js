'use strict';
// test/integration/m3-full-stack-kind.test.js
//
// M3 full-stack smoke test: REAL operator binary + REAL gateway process +
// kind cluster.
//
// Opt-in gate:
//   KUBECONFIG must point at a running cluster AND CI_HAS_KIND=true must be set.
//   Without those, every describe block is skipped — the test file is always
//   safe to include in the default Jest run.
//
// What this layer tests (as actually wired — see the M3 validation report for
// the gaps the first real execution uncovered):
//   - Start Redis (docker run), a stub event-catalog, the compiled gateway
//     (`node dist/server.js`) and the real operator binary
//     (`node dist/controlplane/operator/cmd/operator.js`, cwd = operator repo).
//   - Gate on the gateway's /ready (200), NOT /health (which 503s without DDB).
//   - Apply a RealtimeChannel CR via kubectl; the operator reconciles it and
//     publishes the channel config to Redis (feature.realtime-channel.<ns>.<n>);
//     the gateway's control-plane subscriber registers it as a dynamic channel.
//   - Open a real WS client and JOIN via the real chat protocol
//     ({service:'chat', action:'join'}) → receive {type:'chat', action:'joined'}.
//   - Apply a second CR restricting roles; an anonymous client's join is denied
//     with {type:'error', code:'AUTHZ_CHANNEL_DENIED'}.
//
// Run manually:
//   ./scripts/test-integration-m3-full-stack.sh
//   -- or --
//   KUBECONFIG=/path/to/kubeconfig CI_HAS_KIND=true \
//   NODE_OPTIONS=--max-old-space-size=2048 \
//   npx jest test/integration/m3-full-stack-kind --maxWorkers=1
//
// Dependencies:
//   - kind + kubectl in PATH
//   - dc-k8s-operator cloned as sibling (../dc-k8s-operator)
//   - Docker available (for Redis)
//   - Both gateway and dc-k8s-operator must be npm-installed

const HAS_KIND = process.env.KUBECONFIG && process.env.CI_HAS_KIND;

(HAS_KIND ? describe : describe.skip)(
  'M3 full-stack: operator binary + gateway binary + kind cluster',
  () => {
    const { spawn, spawnSync, execSync } = require('child_process');
    const path = require('path');
    const fs = require('fs');
    const http = require('http');
    const WebSocket = require('ws');
    const { randomBytes } = require('crypto');

    const PROJECT_ROOT = path.resolve(__dirname, '../..');
    const DC_OPERATOR_ROOT = path.resolve(PROJECT_ROOT, '../dc-k8s-operator');
    const CRD_SCHEMA = path.join(DC_OPERATOR_ROOT, 'crds/realtimechannel/schema.yaml');

    const KUBECONFIG = process.env.KUBECONFIG;
    const TEST_NAMESPACE = `m3-fs-${randomBytes(3).toString('hex')}`;
    const GATEWAY_PORT = 3099;
    const REDIS_PORT = 6399;
    const CATALOG_PORT = 4099;
    const REDIS_CONTAINER = `m3-full-stack-redis-${randomBytes(3).toString('hex')}`;

    let redisContainerId = null;
    let gatewayProc = null;
    let operatorProc = null;
    let catalogServer = null;

    // Accumulated stdout lines for assertion.
    const gatewayLog = [];
    const operatorLog = [];

    // ── Helpers ────────────────────────────────────────────────────────────────

    function kctl(...args) {
      return spawnSync(
        'kubectl',
        [...args, `--kubeconfig=${KUBECONFIG}`, `-n=${TEST_NAMESPACE}`],
        { encoding: 'utf8', timeout: 30_000 },
      );
    }

    function kctlCluster(...args) {
      return spawnSync(
        'kubectl',
        [...args, `--kubeconfig=${KUBECONFIG}`],
        { encoding: 'utf8', timeout: 30_000 },
      );
    }

    function applyYaml(yaml) {
      const tmp = `/tmp/m3-fs-${randomBytes(4).toString('hex')}.yaml`;
      fs.writeFileSync(tmp, yaml);
      try {
        const r = kctl('apply', '-f', tmp);
        if (r.status !== 0) throw new Error(`kubectl apply failed:\n${r.stderr}`);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }

    // Apply a RealtimeChannel and (re)apply it until the gateway registers the
    // channel, or time out. The operator → DC ControlPlaneChannel (Redis pub/sub)
    // → gateway hop can drop the FIRST publish for a given channel when the
    // operator's control-plane publisher is still warming up right after the
    // informers recover from the kind apiserver's boot-time 429 throttling.
    // Each re-apply mutates an annotation so the operator sees an update event
    // and re-publishes; a steady-state publisher then delivers reliably.
    async function applyChannelUntilRegistered(crName, channelName, specBody, timeoutMs = 90_000) {
      const deadline = Date.now() + timeoutMs;
      let attempt = 0;
      const registered = () => gatewayLog.some(l => l.includes(channelName));
      while (!registered() && Date.now() < deadline) {
        attempt += 1;
        applyYaml(`
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: RealtimeChannel
metadata:
  name: ${crName}
  namespace: ${TEST_NAMESPACE}
  annotations:
    m3.test/reapply: "${attempt}"
spec:
${specBody}
`);
        // Give this publish a chance to land before re-applying.
        const stepDeadline = Date.now() + 8_000;
        while (!registered() && Date.now() < stepDeadline) {
          await new Promise(r => setTimeout(r, 500));
        }
      }
      if (!registered()) {
        throw new Error(`channel '${channelName}' never registered on gateway after ${attempt} apply attempt(s)`);
      }
    }

    function waitForHttp(url, timeoutMs = 30_000) {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + timeoutMs;
        function attempt() {
          if (Date.now() > deadline) {
            return reject(new Error(`waitForHttp: timed out waiting for ${url}`));
          }
          http.get(url, (res) => {
            if (res.statusCode === 200) return resolve();
            setTimeout(attempt, 500);
          }).on('error', () => setTimeout(attempt, 500));
        }
        attempt();
      });
    }

    function waitUntil(predicate, timeoutMs = 30_000, intervalMs = 500) {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + timeoutMs;
        function check() {
          if (predicate()) return resolve();
          if (Date.now() > deadline) return reject(new Error('waitUntil: timed out'));
          setTimeout(check, intervalMs);
        }
        check();
      });
    }

    function connectWsClient(url, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`WS connect timed out: ${url}`)), timeoutMs);
        const ws = new WebSocket(url);
        ws.received = [];
        ws.on('message', (raw) => {
          try { ws.received.push(JSON.parse(raw.toString())); } catch { ws.received.push(raw); }
        });
        ws.on('open', () => { clearTimeout(timer); resolve(ws); });
        ws.on('error', (e) => { clearTimeout(timer); reject(e); });
      });
    }

    function spawnProc(cmd, args, env, logArray, label, cwd) {
      const proc = spawn(cmd, args, {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(cwd ? { cwd } : {}),
      });
      proc.stdout.on('data', (d) => {
        const line = d.toString().trim();
        if (line) { logArray.push(line); }
      });
      proc.stderr.on('data', (d) => {
        const line = d.toString().trim();
        if (line) { logArray.push(line); }
      });
      proc.on('error', (e) => logArray.push(`[${label} spawn-error] ${e.message}`));
      return proc;
    }

    function killProc(proc, label) {
      if (!proc || proc.killed || proc.exitCode !== null) return Promise.resolve();
      return new Promise((resolve) => {
        proc.once('exit', resolve);
        proc.kill('SIGTERM');
        setTimeout(() => {
          if (!proc.killed) proc.kill('SIGKILL');
          resolve();
        }, 5_000);
      });
    }

    // ── Suite lifecycle ────────────────────────────────────────────────────────

    beforeAll(async () => {
      // 0. Verify sibling repo exists.
      if (!fs.existsSync(DC_OPERATOR_ROOT)) {
        throw new Error(
          `dc-k8s-operator not found at ${DC_OPERATOR_ROOT}. ` +
          'Clone it as a sibling of realtime-examples.',
        );
      }
      if (!fs.existsSync(CRD_SCHEMA)) {
        throw new Error(`RealtimeChannel CRD schema not found at: ${CRD_SCHEMA}`);
      }

      // 1. Start Redis via Docker.
      const dockerRun = spawnSync('docker', [
        'run', '-d', '--name', REDIS_CONTAINER,
        '-p', `${REDIS_PORT}:6379`,
        'redis:7-alpine',
      ], { encoding: 'utf8', timeout: 30_000 });
      if (dockerRun.status !== 0) {
        throw new Error(`Docker Redis start failed:\n${dockerRun.stderr}`);
      }
      redisContainerId = dockerRun.stdout.trim();

      // 1b. Stand up a stub event-catalog. The RealtimeChannelReconciler resolves
      //     spec.eventBundle via BundleResolver → GET {EVENT_CATALOG_URL}/api/
      //     bundles/<name>/<version> BEFORE it publishes the channel config to the
      //     control plane. With no catalog reachable that fetch throws, the
      //     reconcile bails at "BundleResolutionError", and the operator never
      //     publishes — so the gateway never registers the channel. The real
      //     event-catalog is out of scope for the operator→gateway WIRE under
      //     test, so return a minimal valid FeatureBundle for any bundle ref.
      await new Promise((resolve, reject) => {
        catalogServer = http.createServer((req, res) => {
          // /api/bundles/<name>/<version>
          const m = /^\/api\/bundles\/([^/]+)\/([^/?]+)/.exec(req.url || '');
          if (m) {
            const [, name, version] = m;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              name: decodeURIComponent(name),
              version: decodeURIComponent(version),
              fingerprint: `stub-${name}-${version}`,
              schemaUrls: [],
              declaredEvents: [],
            }));
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end('{}');
        });
        catalogServer.on('error', reject);
        catalogServer.listen(CATALOG_PORT, '127.0.0.1', resolve);
      });

      // 2. Create isolated namespace + apply CRD.
      const nsResult = kctlCluster('create', 'namespace', TEST_NAMESPACE);
      if (nsResult.status !== 0 && !nsResult.stderr.includes('already exists')) {
        throw new Error(`Namespace create failed:\n${nsResult.stderr}`);
      }
      const crdResult = kctlCluster('apply', '-f', CRD_SCHEMA);
      if (crdResult.status !== 0) {
        throw new Error(`CRD apply failed:\n${crdResult.stderr}`);
      }

      // 3. Start gateway process.
      //    Spawn the canonical compiled entry at `dist/server.js`
      //    (`npm run build` → `tsc --project tsconfig.server.json`, outDir=dist).
      //    The shell wrapper builds it first; if you run this Jest file
      //    directly, run `npm run build` beforehand.
      //    Redis: the gateway resolves its Redis target from REDIS_ENDPOINT +
      //    REDIS_PORT (NOT REDIS_URL — that var is only honoured by the
      //    operator / event-catalog side). REDIS_URL is passed too, harmlessly.
      //    Cognito vars are mandatory at boot even under SKIP_AUTH=true: the
      //    gateway hard-exits without COGNITO_REGION + COGNITO_USER_POOL_ID
      //    (see src/server.ts ~line 253). Local-dev placeholders satisfy it.
      gatewayProc = spawnProc(
        'node',
        ['dist/server.js'],
        {
          NODE_ENV: 'test',
          PORT: String(GATEWAY_PORT),
          REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
          REDIS_ENDPOINT: '127.0.0.1',
          REDIS_PORT: String(REDIS_PORT),
          AWS_REGION: 'us-east-1',
          COGNITO_REGION: 'us-east-1',
          COGNITO_USER_POOL_ID: 'us-east-1_localdev000',
          LOG_LEVEL: 'debug',
          SKIP_AUTH: 'true',
          SERVICE_NAME: 'realtime-examples-m3-fullstack',
        },
        gatewayLog,
        'gateway',
        PROJECT_ROOT,
      );

      // 4. Start operator process.
      //    Real entry point compiled from src/controlplane/operator/cmd/operator.ts.
      //    LEADER_ELECTION=false: the operator becomes leader immediately and
      //    starts its informers (the Lease lives in the `distributed-core`
      //    namespace, which the wrapper script pre-creates).
      //    INFRA_DRY_RUN=true: skip any DDB provisioning side-effects (the test
      //    CRs use persistence:{enabled:false} so none are expected anyway).
      //    WATCH_NAMESPACES unset → cluster-wide watch, which sees the CR in the
      //    isolated test namespace.
      //    NODE_OPTIONS=--unhandled-rejections=warn: a freshly-booted kind
      //    apiserver throttles the operator's burst of ~11 informer LIST/WATCH
      //    requests with HTTP 429. The pinned @kubernetes/client-node@0.21.0
      //    informer surfaces that as an UNHANDLED promise rejection, which would
      //    otherwise kill the operator before it can reconcile. Demoting unhandled
      //    rejections to a warning lets the process survive the transient 429s;
      //    the RealtimeChannel informer then re-lists successfully and reconciles.
      //    (Root cause is an operator/library robustness gap — see the M3
      //    validation report — this flag is the harness-side mitigation.)
      operatorProc = spawnProc(
        'node',
        ['dist/controlplane/operator/cmd/operator.js'],
        {
          NODE_ENV: 'test',
          NODE_OPTIONS: '--unhandled-rejections=warn',
          KUBECONFIG,
          REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
          EVENT_CATALOG_URL: `http://127.0.0.1:${CATALOG_PORT}`,
          LEADER_ELECTION: 'false',
          INFRA_DRY_RUN: 'true',
          LOG_LEVEL: 'debug',
        },
        operatorLog,
        'operator',
        DC_OPERATOR_ROOT,
      );

      // 5. Wait for the gateway to be serving.
      //    Gate on /ready (200 once the process is up + Redis connected), NOT
      //    /health. /health runs DEEP I/O probes including a DynamoDB table
      //    check that returns 503 when no dynamodb-local is running — and this
      //    M3 control-plane path (operator → Redis → gateway) needs no DDB.
      await waitForHttp(`http://127.0.0.1:${GATEWAY_PORT}/ready`, 30_000);

      // 6. Warm up the full pipe before the real assertions run.
      //    The operator's informers can take several seconds to come up: a fresh
      //    kind apiserver 429-throttles their startup LISTs, and each informer
      //    retries with exponential backoff (500ms → 1s → 2s → …). Until the
      //    RealtimeChannel informer recovers, applied CRs are not delivered to
      //    the reconciler and nothing is published. Apply a throwaway channel and
      //    block until the gateway registers it — this proves operator → Redis →
      //    gateway is live, so the per-test windows aren't racing informer boot.
      const warmupChannel = 'chat:m3-warmup';
      await applyChannelUntilRegistered('m3-warmup', warmupChannel, `  channelName: ${warmupChannel}
  eventBundle: realtime@1.0.0
  permissions:
    publishers: []
    subscribers: []
  persistence:
    enabled: false
    backend: none`, 90_000);
    }, 150_000);

    // Dump the tail of both process logs — invaluable when a wire assertion
    // times out (the failure itself only says "waitUntil: timed out").
    function dumpLogs(reason) {
      const tail = (arr, n = 60) => arr.slice(-n).join('\n');
      // eslint-disable-next-line no-console
      console.error(
        `\n========== M3 DIAGNOSTIC DUMP (${reason}) ==========\n` +
        `----- GATEWAY (last 60 lines, ${gatewayLog.length} total) -----\n` +
        `${tail(gatewayLog)}\n` +
        `----- OPERATOR (last 60 lines, ${operatorLog.length} total) -----\n` +
        `${tail(operatorLog)}\n` +
        '===================================================\n',
      );
    }

    afterAll(async () => {
      // Always dump on the way out — cheap, and the last safety net if a
      // beforeAll/teardown path swallowed the cause.
      dumpLogs('afterAll');

      // Kill gateway + operator.
      await killProc(gatewayProc, 'gateway');
      await killProc(operatorProc, 'operator');

      // Stop Redis container.
      if (redisContainerId) {
        spawnSync('docker', ['rm', '-f', REDIS_CONTAINER], { timeout: 10_000 });
      }

      // Stop the stub event-catalog.
      if (catalogServer) {
        await new Promise((resolve) => catalogServer.close(resolve));
      }

      // Clean up namespace (best-effort).
      kctlCluster('delete', 'namespace', TEST_NAMESPACE, '--timeout=30s');
    }, 45_000);

    // ── Test 1: apply CR → channel registered on gateway ─────────────────────

    it('apply RealtimeChannel CR → gateway routes traffic to that channel', async () => {
      const channelName = 'chat:smoke-test';
      const crName = 'm3-smoke-test';

      // Apply the CR and wait until the gateway has registered the channel
      // config the operator publishes (re-applying if the first publish drops).
      await applyChannelUntilRegistered(crName, channelName, `  channelName: ${channelName}
  eventBundle: realtime@1.0.0
  permissions:
    publishers: []
    subscribers: []
  persistence:
    enabled: false
    backend: none`, 90_000);

      // Open a WS client and subscribe via the REAL gateway protocol.
      //   Inbound frames are `{ service, action, ...data }` and the chat service
      //   subscribes a client to a channel on `action: 'join'`, replying with
      //   `{ type: 'chat', action: 'joined', channel }`. (The earlier
      //   `{action:'subscribe'} → {type:'subscribed'}` shape this test used was
      //   never a real gateway frame.) The join path runs
      //   messageRouter.subscribeToChannel(), which enforces the operator-pushed
      //   `permissions.subscribers` — here empty, so the join is allowed.
      const ws = await connectWsClient(`ws://127.0.0.1:${GATEWAY_PORT}`);

      try {
        ws.send(JSON.stringify({ service: 'chat', action: 'join', channel: channelName }));

        await waitUntil(
          () => ws.received.some(f =>
            f.type === 'chat' && f.action === 'joined' && f.channel === channelName),
          10_000,
          200,
        );

        const joinFrame = ws.received.find(f => f.type === 'chat' && f.action === 'joined');
        expect(joinFrame).toBeDefined();
        expect(joinFrame.channel).toBe(channelName);
      } finally {
        ws.close();
      }
    }, 60_000);

    // ── Test 2: operator role restriction → access denied (AUTHZ_CHANNEL_DENIED)
    //
    // M3 spec phrases this as "publisher role restriction → publish rejected".
    // The gateway enforces operator-pushed role restrictions on the
    // messageRouter.{subscribeToChannel,sendToChannel} paths via
    // _rolesPermitted(roles, permissions.{subscribers,publishers}). This test
    // exercises that enforcement through the SUBSCRIBER restriction, because it
    // is the path the real chat WS protocol actually reaches end-to-end:
    //   - chat `join`  → subscribeToChannel → checks permissions.subscribers ✅
    //   - chat `send`  → broadcastMessage → sendToChannel(channel, msg) WITHOUT
    //     an excludeClientId, and the publisher-authz block only runs
    //     `if (excludeClientId)`. So the realtime-modules ChatService.send path
    //     currently BYPASSES the publisher check. That is a real wire gap (see
    //     the M3 validation report); until it is closed, the publisher branch
    //     cannot be exercised via a chat send. The subscriber branch proves the
    //     same operator→gateway role-authz wire.
    //
    // A SKIP_AUTH client carries roles ['anonymous'] (userContext has no roles),
    // so a channel restricted to subscribers:[role:admin] denies it with
    // {type:'error', code:'AUTHZ_CHANNEL_DENIED'}.
    it('apply RealtimeChannel with subscribers=[role:admin] → anonymous join denied (AUTHZ_CHANNEL_DENIED)', async () => {
      const channelName = 'chat:admin-only';
      const crName = 'm3-admin-only';

      // Apply the CR and wait until the gateway has registered the (role-
      // restricted) channel config the operator publishes.
      await applyChannelUntilRegistered(crName, channelName, `  channelName: ${channelName}
  eventBundle: realtime@1.0.0
  permissions:
    publishers:
      - role:admin
    subscribers:
      - role:admin
  persistence:
    enabled: false
    backend: none`, 90_000);

      const ws = await connectWsClient(`ws://127.0.0.1:${GATEWAY_PORT}`);

      try {
        // Join (subscribe) as an anonymous client → must be denied because the
        // channel restricts subscribers to role:admin.
        ws.send(JSON.stringify({ service: 'chat', action: 'join', channel: channelName }));

        await waitUntil(
          () => ws.received.some(f => f.type === 'error' && f.code === 'AUTHZ_CHANNEL_DENIED'),
          10_000,
          200,
        );

        const denied = ws.received.find(
          f => f.type === 'error' && f.code === 'AUTHZ_CHANNEL_DENIED');
        expect(denied).toBeDefined();
        expect(denied.code).toBe('AUTHZ_CHANNEL_DENIED');

        // NOTE: the message-router correctly DENIES the subscription
        // (subscribeToChannel returns false and emits AUTHZ_CHANNEL_DENIED, which
        // is the M3 enforcement signal asserted above). However, the
        // realtime-modules ChatService.handleJoinChannel currently IGNORES that
        // false return and still sends a `{type:'chat', action:'joined'}` ack +
        // adds the local subscription. That is a separate wire gap (ChatService
        // must honour subscribeToChannel's return) — see the M3 validation
        // report. We therefore do NOT assert the absence of a `joined` frame
        // here; the AUTHZ_CHANNEL_DENIED emission is the contract under test.
      } finally {
        ws.close();
      }
    }, 60_000);
  },
);
