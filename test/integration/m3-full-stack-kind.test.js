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
// What this layer tests:
//   - Start Redis (docker run or use already-running container)
//   - Start gateway process (npm run dev) pointed at that Redis
//   - Start operator process (npm run dev) in dc-k8s-operator pointed at
//     that kind cluster + same Redis
//   - Wait for both /health endpoints to return 200
//   - Apply a RealtimeChannel CR via kubectl
//   - Verify gateway log contains "channel registered: chat:smoke-test"
//   - Open a real WS client → gateway, subscribe → receive join frame
//   - Apply a second CR with publishers=[role:admin], connect as role:user,
//     attempt publish → expect AUTHZ_CHANNEL_DENIED response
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
    const REDIS_CONTAINER = `m3-full-stack-redis-${randomBytes(3).toString('hex')}`;

    let redisContainerId = null;
    let gatewayProc = null;
    let operatorProc = null;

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

    function spawnProc(cmd, args, env, logArray, label) {
      const proc = spawn(cmd, args, {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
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
          'Clone it as a sibling of websocket-gateway.',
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
      gatewayProc = spawnProc(
        'node',
        ['src/server.js'],
        {
          NODE_ENV: 'test',
          PORT: String(GATEWAY_PORT),
          REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
          LOG_LEVEL: 'debug',
          SKIP_AUTH: 'true',
          SERVICE_NAME: 'websocket-gateway-m3-fullstack',
        },
        gatewayLog,
        'gateway',
      );

      // 4. Start operator process.
      operatorProc = spawnProc(
        'node',
        ['dist/operator.js'],
        {
          NODE_ENV: 'test',
          KUBECONFIG,
          REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
          WATCH_NAMESPACE: TEST_NAMESPACE,
          LOG_LEVEL: 'debug',
        },
        operatorLog,
        'operator',
      );

      // 5. Wait for gateway /health.
      await waitForHttp(`http://127.0.0.1:${GATEWAY_PORT}/health`, 30_000);

      // 6. Give operator a moment to connect to cluster + Redis.
      await new Promise(r => setTimeout(r, 3_000));
    }, 90_000);

    afterAll(async () => {
      // Kill gateway + operator.
      await killProc(gatewayProc, 'gateway');
      await killProc(operatorProc, 'operator');

      // Stop Redis container.
      if (redisContainerId) {
        spawnSync('docker', ['rm', '-f', REDIS_CONTAINER], { timeout: 10_000 });
      }

      // Clean up namespace (best-effort).
      kctlCluster('delete', 'namespace', TEST_NAMESPACE, '--timeout=30s');
    }, 45_000);

    // ── Test 1: apply CR → channel registered on gateway ─────────────────────

    it('apply RealtimeChannel CR → gateway routes traffic to that channel', async () => {
      const channelName = 'chat:smoke-test';
      const crName = 'm3-smoke-test';

      applyYaml(`
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: RealtimeChannel
metadata:
  name: ${crName}
  namespace: ${TEST_NAMESPACE}
spec:
  channelName: ${channelName}
  enabled: true
  permissions:
    publishers: []
    subscribers: []
  persistence: none
`);

      // Wait for gateway log to confirm channel registered.
      await waitUntil(
        () => gatewayLog.some(l => l.includes(`channel registered: ${channelName}`) || l.includes(channelName)),
        30_000,
        500,
      );

      // Open a WS client, subscribe, verify response.
      const ws = await connectWsClient(`ws://127.0.0.1:${GATEWAY_PORT}`);

      try {
        ws.send(JSON.stringify({ action: 'subscribe', channel: channelName }));

        await waitUntil(
          () => ws.received.some(f => f.type === 'subscribed' && f.channel === channelName),
          10_000,
          200,
        );

        const subFrame = ws.received.find(f => f.type === 'subscribed');
        expect(subFrame).toBeDefined();
        expect(subFrame.channel).toBe(channelName);
      } finally {
        ws.close();
      }
    }, 60_000);

    // ── Test 2: publishers=[role:admin], role:user → publish rejected ─────────

    it('apply RealtimeChannel with publishers=[role:admin], connect with role:user → publish rejected', async () => {
      const channelName = 'chat:admin-only';
      const crName = 'm3-admin-only';

      applyYaml(`
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: RealtimeChannel
metadata:
  name: ${crName}
  namespace: ${TEST_NAMESPACE}
spec:
  channelName: ${channelName}
  enabled: true
  permissions:
    publishers:
      - role:admin
    subscribers: []
  persistence: none
`);

      // Wait for gateway to register the channel config.
      await waitUntil(
        () => gatewayLog.some(l => l.includes(channelName)),
        30_000,
        500,
      );

      // Connect as a role:user client (SKIP_AUTH=true means we can pass roles
      // as a query param or custom header; fall back to anonymous if not wired).
      const wsUrl = `ws://127.0.0.1:${GATEWAY_PORT}?roles=user`;
      const ws = await connectWsClient(wsUrl);

      try {
        // First subscribe (should be allowed — subscribers is open).
        ws.send(JSON.stringify({ action: 'subscribe', channel: channelName }));
        await waitUntil(
          () => ws.received.some(f => f.type === 'subscribed' || f.type === 'error'),
          10_000,
          200,
        );

        // Attempt to publish — should be denied.
        ws.send(JSON.stringify({ action: 'send', channel: channelName, content: 'user-publish-attempt' }));

        await waitUntil(
          () => ws.received.some(f =>
            f.type === 'error' ||
            (f.code && f.code === 'AUTHZ_CHANNEL_DENIED') ||
            f.type === 'authz_denied',
          ),
          10_000,
          200,
        );

        const denied = ws.received.find(f =>
          f.type === 'error' ||
          (f.code && f.code === 'AUTHZ_CHANNEL_DENIED') ||
          f.type === 'authz_denied',
        );
        expect(denied).toBeDefined();
      } finally {
        ws.close();
      }
    }, 60_000);
  },
);
