# WebSocket Gateway - Local K8s Development with Tilt
# Usage: colima start --kubernetes && tilt up --port=11350
#
# The `--port=11350` flag bumps the Tilt UI off the default 10350 so it
# doesn't collide with sibling project Tilts. (Tilt's own port is a CLI
# flag, not Tiltfile config.) Convention across projects: 1xxxx range,
# project-prefixed.
#
# Two modes (auto-detected):
#   * standalone — Tilt deploys redis + dynamodb-local pods alongside
#     the gateway. Self-contained; nothing else needs to be running.
#   * shared    — Tilt picks up values-shared-local.yaml when
#     $AGENT_HUB_ROOT/.shared-services.json exists. Skips deploying
#     the redis + dynamodb pods (the chart renders ExternalName
#     aliases instead — see hub#99) and consumes the host-side stack
#     started by `$AGENT_HUB_ROOT/scripts/start-shared-services.sh`.
#     Operator brings shared services up FIRST, then `tilt up`.

# --- Configuration ---
allow_k8s_contexts('colima')

# All workloads land in the `websocket-gateway` namespace so multiple
# project Tilts can coexist on one colima cluster without collisions.
# Sibling projects (vnl-ads, live-streaming, etc.) own their own namespaces.
NAMESPACE = 'websocket-gateway'

# Ensure the namespace exists before any Helm-rendered resource references it.
# (`k8s_namespace()` only sets a default for resources without one — it does
# NOT create the Namespace object itself.)
k8s_yaml(blob('''
apiVersion: v1
kind: Namespace
metadata:
  name: ''' + NAMESPACE + '''
  labels:
    app.kubernetes.io/part-of: websocket-gateway
'''))

# --- Host-side port allocations ---
# Project-prefixed range (1xxxx) keeps wsg ports visually grouped and far
# from sibling projects' defaults. In-cluster Service/container ports are
# unchanged — only the host-facing port-forwards differ.
HOST_PORT_GATEWAY = 18080
HOST_PORT_PLATFORM_API = 13001
HOST_PORT_REDIS = 16379
HOST_PORT_DYNAMODB = 18000

# --- Bedrock-mode auto-detect ---
# Touch ~/.tilt-claude-bedrock on a Bedrock machine to opt the
# claude-code provider into Bedrock auth (CLAUDE_CODE_USE_BEDROCK=1 +
# inference-profile-ARN model translation). Subscription is the
# default. See k8s/helm/websocket-gateway/values-bedrock-local.yaml.
BEDROCK_MARKER = os.getenv('HOME', '/root') + '/.tilt-claude-bedrock'
BEDROCK_MODE = os.path.exists(BEDROCK_MARKER)
if BEDROCK_MODE:
    print('[tilt] claude-code bedrock mode (marker: ' + BEDROCK_MARKER + ')')
else:
    print('[tilt] claude-code subscription mode (no bedrock marker found)')

# --- Shared-services auto-detect ---
HUB_ROOT = os.getenv('AGENT_HUB_ROOT', '')
SHARED_STATE_FILE = HUB_ROOT + '/.shared-services.json' if HUB_ROOT else ''
SHARED_MODE = bool(HUB_ROOT) and os.path.exists(SHARED_STATE_FILE)
if SHARED_MODE:
    print('[tilt] shared-services mode (state file: ' + SHARED_STATE_FILE + ')')
else:
    print('[tilt] standalone mode (no AGENT_HUB_ROOT/.shared-services.json detected)')

# --- Sync sibling repos into the build context ---
# Each frontend/server file: dep points at a `.<name>/` directory inside the
# gateway repo. Docker build contexts can't escape `.`, so we rsync the
# siblings in before any build runs. Same on the host: vite reads source
# directly from `.realtime-modules/src/...` via alias in vite.config.ts.
# Excludes node_modules + .git to keep the contexts small.
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../ui-components/ .ui-components/')
# ui-components peer-dep shim: frontend/vite.config.ts aliases
# `@connorhoehn/ui-components/integrations/realtime-modules` (and the
# tiptap adapter subpath) to .ui-components/src/... so we get live
# rsynced source instead of the pinned node_modules dist. That works
# at runtime — but inside the Docker build, Rollup walks UP from
# /.ui-components/src/lib/cn.ts looking for a `node_modules/clsx`,
# never reaches /build/node_modules, and fails the vite build with
# "Rollup failed to resolve import 'clsx'". (Silently — the deployed
# pod keeps running the previously-built image, so Tilt's UI shows
# runtimeStatus:ok while updateStatus:error stays hidden.)
#
# Fix: ship JUST the three ui-components direct deps into
# .ui-components/node_modules/ so Rollup's upward walk resolves
# locally. Full node_modules tree is 295MB; clsx + cmdk +
# tailwind-merge total ~1MB, so this is cheap.
local('mkdir -p .ui-components/node_modules')
local('rsync -a --delete ../ui-components/node_modules/clsx/          .ui-components/node_modules/clsx/')
local('rsync -a --delete ../ui-components/node_modules/tailwind-merge/ .ui-components/node_modules/tailwind-merge/')
local('rsync -a --delete ../ui-components/node_modules/cmdk/          .ui-components/node_modules/cmdk/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../realtime-modules/ .realtime-modules/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../distributed-core/ .distributed-core/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../event-catalog/ .event-catalog/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../service-runtime/ .service-runtime/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../message-queue/ .message-queue/')

# platform-api lives at ../platform-api; its Dockerfile expects siblings at
# platform-api/.<name>/. Populate them from each sibling repo.
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../distributed-core/ ../platform-api/.distributed-core/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../event-catalog/  ../platform-api/.event-catalog/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../service-runtime/ ../platform-api/.service-runtime/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../pipeline-runtime/ ../platform-api/.pipeline-runtime/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../message-queue/ ../platform-api/.message-queue/')

# message-queue needs distributed-core rsynced INTO its own build context
# (its Dockerfile uses file:./.distributed-core).
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../distributed-core/ ../message-queue/.distributed-core/')

# LVS (live-video-streaming) has its own Dockerfile that COPYs
# `distributed-core/` (no leading dot) and `.ui-components/` from its repo
# root. Populate both before LVS docker_build runs. LVS package.json
# references `file:../distributed-core` — its Dockerfile rewrites the path
# at build time, so we just need the dirs present.
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../distributed-core/ ../live-video-streaming/distributed-core/')
local('rsync -a --delete --exclude node_modules --exclude .git --exclude .agent --exclude .agent-hub --exclude .claude --exclude coverage --exclude test-results --exclude storybook-static ../ui-components/ ../live-video-streaming/.ui-components/')

# Post-rsync rewrites: each sibling's package.json originally references
# its own siblings via github: or `file:../X` (matching the host layout
# /Users/.../Projects/). In our rsync layout siblings live at /.X/, so
# we rewrite cross-sibling refs and strip prepare scripts that would try
# to rebuild already-shipped dist/.
local('node ./scripts/normalize-rsynced-siblings.mjs')

# --- Build gateway Docker image ---
docker_build(
    'websocket-gateway',
    '.',
    dockerfile='Dockerfile',
    # No live_update: runtime stage no longer carries the TypeScript toolchain
    # (compile happens in a builder stage). On src/ changes Tilt does a full
    # image rebuild — slower (~30s) but guarantees the deployed pod reflects
    # the committed source.
    #
    # Reliability note: when this rebuild fails (e.g. vite stage can't
    # resolve a sibling peer dep), Tilt does NOT roll back to the prior
    # image — the previously-built `websocket-gateway:latest` keeps
    # serving and the resource UI shows runtimeStatus:ok while
    # updateStatus:error stays buried. To surface failures: watch the
    # Tilt UI for the red "Update failed" badge or run
    # `tilt --port=11350 logs --source=build wsg-websocket-gateway-gateway`.
    # See the peer-dep rsync block above for the most recent silent-fail
    # we patched (Rollup couldn't find clsx from .ui-components/src/).
    #
    # NOTE: .ui-components/node_modules is INTENTIONALLY NOT ignored
    # here — the upstream rsync block ships clsx/cmdk/tailwind-merge
    # into that path so the in-container vite build can resolve them.
    # Re-adding it to the ignore list will resurrect the silent-fail.
    ignore=[
        'frontend/node_modules',
        'node_modules',
        '.planning',
        'k8s',
        'test',
        'bin',
        'cdk.json',
        'cdk-outputs.json',
        '.git',
        '.realtime-modules/node_modules',
        '.distributed-core/node_modules',
    ],
)

# --- Build platform-api Docker image ---
# Lives at ../platform-api (sibling directory). Build context is the parent
# directory. Dependencies are fetched from GitHub during npm install.
docker_build(
    'platform-api',
    '..',
    dockerfile='../platform-api/Dockerfile',
    only=['platform-api'],
    live_update=[
        sync('../platform-api/src', '/app/src'),
        run(
            'cd /app && NODE_OPTIONS="--max-old-space-size=1024" ' +
            'npx tsc --noCheck --project tsconfig.build.json 2>&1 || ' +
            '{ echo "##### [live-update] tsc FAILED — pod is still running prior dist/. ' +
            'Fix the syntax error or rebuild the image (touch Dockerfile). #####"; exit 0; }; ' +
            'kill 1 || true',
            trigger=['../platform-api/src'],
        ),
    ],
    ignore=[
        'node_modules',
        'dist',
        '.git',
        '*/.git',
        '**/node_modules',
    ],
)

# --- Build message-queue Docker image ---
# Lives at ../message-queue (sibling). Pipeline events flow through it:
# platform-api publishes step/run events; gateway long-polls PIPELINE_EVENTS.
# Without MQ deployed, no live pipeline annotations reach the frontend.
docker_build(
    'message-queue',
    '../message-queue',
    dockerfile='../message-queue/Dockerfile',
    ignore=[
        'node_modules',
        'dist/admin',
        '.git',
        'coverage',
        'test',
        '.distributed-core/node_modules',
    ],
)

# --- Deploy message-queue Helm chart ---
# Single-replica + cluster disabled — multi-node Raft is overkill for local dev.
k8s_yaml(helm(
    '../message-queue/helm/message-queue',
    name='mq',
    namespace=NAMESPACE,
    set=[
        'replicaCount=1',
        'image.repository=message-queue',
        'image.tag=latest',
        'image.pullPolicy=IfNotPresent',
        'config.clusterEnabled=false',
        'podDisruptionBudget.enabled=false',
        'persistence.enabled=false',
    ],
))

# --- Build LVS (live-video-streaming) SFU image ---
# Lives at ../live-video-streaming. platform-api proxies /api/video/sessions
# to it via VIDEO_API_URL env. Multi-stage Dockerfile builds ffmpeg + admin UI
# + node SFU; deps (distributed-core, ui-components) rsynced above.
docker_build(
    'live-streaming/sfu',
    '../live-video-streaming',
    dockerfile='../live-video-streaming/Dockerfile',
    ignore=[
        'node_modules',
        '.git',
        'coverage',
        'test',
        'distributed-core/node_modules',
        '.ui-components/node_modules',
    ],
)

# --- Deploy minimal SFU pod ---
# Just enough to satisfy platform-api's POST /api/video/sessions API surface.
# Full LVS production deployment is multi-replica StatefulSet + coturn + redis
# + ingress (see ../live-video-streaming/k8s/); this single-pod stub serves
# the HTTP API at :3001 so the hangout button stops 502'ing. WebRTC media
# routing past the API call would require the full deployment.
k8s_yaml(blob('''
apiVersion: v1
kind: Service
metadata:
  name: lvs-sfu
  namespace: ''' + NAMESPACE + '''
spec:
  selector:
    app: lvs-sfu
  ports:
    - name: http
      port: 3001
      targetPort: 3001
    - name: rtc-tcp
      port: 40001
      targetPort: 40001
      protocol: TCP
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: lvs-sfu
  namespace: ''' + NAMESPACE + '''
spec:
  replicas: 1
  selector:
    matchLabels:
      app: lvs-sfu
  template:
    metadata:
      labels:
        app: lvs-sfu
        app.kubernetes.io/component: lvs-sfu
    spec:
      containers:
        - name: sfu
          image: live-streaming/sfu
          imagePullPolicy: Never
          env:
            - name: NODE_ID
              valueFrom: { fieldRef: { fieldPath: metadata.name } }
            - name: POD_IP
              valueFrom: { fieldRef: { fieldPath: status.podIP } }
            - name: PORT
              value: "3001"
            - name: ADMIN_TOKEN
              value: admin
            # HMAC secret for outbound webhook signatures. Must match
            # platformApi.env.LVS_WEBHOOK_SECRET (set in Helm overrides
            # below). Dev fixed value; rotate via secrets in prod.
            - name: WEBHOOK_HMAC_SECRET
              value: dev-lvs-webhook-secret
            # Single-node mode: no peer messaging, no cluster gossip.
            - name: SEED_NODES
              value: ""
            - name: IS_DASHBOARD
              value: "true"
            # Reuse the gateway's redis (port 6379), not LVS's own redis (6377).
            - name: REDIS_URL
              value: redis://wsg-websocket-gateway-redis:6379
            # mediasoup UDP RTC port — primary path for subscriber media
            # (RTP from SFU → browser). 127.0.0.1 doesn't work under colima
            # because macOS's `vz` virtualization framework doesn't forward
            # UDP hostPort cleanly — packets to 127.0.0.1:40000 vanish into
            # macOS without reaching the colima VM. Announce the colima VM
            # IP instead (192.168.64.2) so browser sends UDP directly to
            # the VM, where iptables NAT already DNATs to the pod IP. To
            # change this for another colima profile: run
            # `colima list` and use that VM's address.
            - name: MEDIASOUP_RTC_PORT
              value: "40000"
            - name: MEDIASOUP_ANNOUNCED_IP
              value: "192.168.64.2"
            # ICE-TCP fallback also announces the VM IP for symmetry.
            - name: MEDIASOUP_RTC_TCP_PORT
              value: "40001"
            - name: MEDIASOUP_ANNOUNCED_IP_TCP
              value: "192.168.64.2"
            # Disable per-pod TCP port staggering — single-pod Deployment
            # has no StatefulSet ordinal, so keep TCP port fixed at 40001.
            - name: MEDIASOUP_RTC_TCP_PORT_PER_POD
              value: "false"
            - name: ENABLE_UDP
              value: "true"
            - name: MESH_ANNOUNCED_IP
              valueFrom: { fieldRef: { fieldPath: status.podIP } }
            # Recording output dir — mounted from the host (colima VM) so
            # recordings survive pod restarts. RecordingManager writes
            # fragmented MP4s here; the DVR playlist endpoint reads them
            # back. Default is /tmp/recordings; pinning here keeps Tilt
            # consistent with the volume mount below.
            - name: RECORDING_DIR
              value: /var/recordings
            # Disk-space floor (in GB) the recorder requires before
            # ffmpeg starts. Below this it refuses with a 507. Local-dev
            # hostPath shares the colima VM disk, so keep this low so
            # tests don't fail on a fullish dev machine.
            - name: RECORDING_MIN_FREE_GB
              value: "0.5"
            # Webhook envelope format LVS emits. platform-api's
            # /hooks/lvs/recording receiver normalizes BOTH 'bare' and
            # 'eventbridge', but we pin to 'bare' here for deterministic
            # behavior (also matches the default 'native' shape — same
            # { id, type, channelArn, occurredAt, data } envelope).
            - name: WEBHOOK_FORMAT
              value: bare
          volumeMounts:
            - name: recordings
              mountPath: /var/recordings
          ports:
            - { containerPort: 3001,  name: http,    protocol: TCP }
            # hostPort exposes the ICE-TCP + RTC-UDP ports directly on the
            # colima VM, bypassing Tilt's TCP-only port_forwards. This is what
            # makes UDP media actually reach the pod — `kubectl port-forward`
            # doesn't forward UDP. Without UDP the browser falls back to
            # ICE-TCP which can't sustain video bandwidth → frozen frames
            # after the first keyframe.
            - { containerPort: 40001, hostPort: 40001, name: rtc-tcp, protocol: TCP }
            - { containerPort: 40000, hostPort: 40000, name: rtc-udp, protocol: UDP }
      volumes:
        # Persistent recordings volume — hostPath to a dir on the colima
        # VM. DirectoryOrCreate so the first boot doesn't need a manual
        # mkdir. Survives lvs-sfu pod restarts; cleared only when colima
        # is reset. In prod, swap for an S3 destination via
        # `recordingConfiguration.destination=s3` on channel-create.
        - name: recordings
          hostPath:
            path: /var/lib/wsg-recordings
            type: DirectoryOrCreate
'''))

# --- Deploy Helm chart ---
HELM_VALUES = []
if SHARED_MODE:
    HELM_VALUES.append('k8s/helm/websocket-gateway/values-shared-local.yaml')
if BEDROCK_MODE:
    HELM_VALUES.append('k8s/helm/websocket-gateway/values-bedrock-local.yaml')

k8s_yaml(helm(
    'k8s/helm/websocket-gateway',
    name='wsg',
    namespace=NAMESPACE,
    values=HELM_VALUES,
    set=[
        'platformApi.extraVolumes[0].name=claude-creds',
        'platformApi.extraVolumes[0].hostPath.path=' + os.getcwd() + '/.tilt-claude',
        'platformApi.extraVolumes[0].hostPath.type=DirectoryOrCreate',
        'platformApi.extraVolumes[1].name=aws-creds',
        'platformApi.extraVolumes[1].hostPath.path=' + os.getenv('HOME', '/root') + '/.aws',
        'platformApi.extraVolumes[1].hostPath.type=DirectoryOrCreate',
        'gateway.extraVolumes[0].name=aws-creds',
        'gateway.extraVolumes[0].hostPath.path=' + os.getenv('HOME', '/root') + '/.aws',
        'gateway.extraVolumes[0].hostPath.type=DirectoryOrCreate',
        # MQ wiring — both gateway and platform-api talk to the in-cluster
        # message-queue Service. Without these, pipeline run events have no
        # delivery path → no live annotations in the pipeline UI. Both
        # configmaps render env keys from `.{gateway,platformApi}.env`.
        'gateway.env.MESSAGE_QUEUE_URL=http://mq-message-queue:3000',
        'platformApi.env.MESSAGE_QUEUE_URL=http://mq-message-queue:3000',
        # Pipeline events in event-catalog are declared transport='signal'
        # (Redis pub/sub). With this flag, gateway runs the Redis-side
        # pipeline-relay alongside MQ, so the events actually reach WS clients.
        # Without it the gateway only polls MQ and the signal events go
        # unread → no live annotations in the pipeline UI.
        'gateway.env.PIPELINE_USE_REDIS_RELAY=true',
        # LVS proxy — platform-api POSTs /api/video/sessions, forwards channel
        # create/end/participant-token calls to the SFU here. Without VIDEO_API_URL
        # set, callSfu() blows up with EHOSTUNREACH and the hangout overlay 502s.
        'platformApi.env.VIDEO_API_URL=http://lvs-sfu:3001',
        # Browser-reachable LVS URL. VIDEO_API_URL is the cluster-internal
        # DNS, which the user's browser can't resolve. VIDEO_PUBLIC_URL is
        # what platform-api hands back in any URL the FE needs to fetch
        # (recording playlists, signed thumbnail proxies, etc).
        'platformApi.env.VIDEO_PUBLIC_URL=http://localhost:3901',
        'platformApi.env.VIDEO_ADMIN_TOKEN=admin',
        # LVS recording webhook — shared HMAC secret between LVS
        # (dispatcher) and platform-api (receiver). Dev-only fixed
        # value; rotate via secrets in prod.
        'platformApi.env.LVS_WEBHOOK_SECRET=dev-lvs-webhook-secret',
        # Bootstrap config — on platform-api start, register a global
        # webhook subscription with LVS so recording.completed events
        # land at /hooks/lvs/recording. Idempotent (subscription IDs
        # tracked in Redis to survive restarts).
        'platformApi.env.LVS_WEBHOOK_BOOTSTRAP_URL=http://wsg-websocket-gateway-platform-api:3001/hooks/lvs/recording',
        # Expand ENABLED_SERVICES — chart default omits call/room/activity/
        # social/document-events/ingest. Without 'call' the hangout invite
        # signaling path is dropped and the callee never sees an incoming-call
        # popup. 'room' is the slug-addressed room-occupancy service; the
        # validator already accepts room:* lobby messages, but the WS
        # session/connected frame only advertises services listed here, so
        # client introspection (capability negotiation) needs 'room' present.
        'gateway.env.ENABLED_SERVICES=chat\\,presence\\,cursor\\,reaction\\,crdt\\,pipeline\\,call\\,room\\,activity\\,social\\,document-events\\,ingest',
        # Lane 6 fix: flip presence-service reads to the CRDT registry as
        # the authoritative source (falls back to in-memory on miss).
        # WSG_PRESENCE_REGISTRY_ENABLED (chart default 'true') only turns
        # on the shadow-WRITE — without this companion flag the
        # registry-merge subscribe is rendered ineffective because reads
        # never consult it. Set on gateway pod only; src/realtime-fanout/
        # presence-service.ts L203 reads it.
        'gateway.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE=true',
        # Make DDB_TABLE_PREFIX explicit on the gateway side (matches the
        # platform-api configmap which already defaults to ""). In
        # standalone mode both pods use the empty prefix so DDB table
        # names line up byte-for-byte (e.g., gateway writes
        # `call-session-bindings`, platform-api reads it under the same
        # name). values-shared-local.yaml overrides both to `gateway_`
        # so the prefix tracks together — having it explicit here
        # prevents silent drift if one side is changed later.
        'gateway.env.DDB_TABLE_PREFIX=',
    ],
))

# --- Resource configuration ---
# Resource names match Helm deployment names: {release}-{chart}-{component}.
# In shared mode the redis + dynamodb workloads aren't deployed (the chart
# renders ExternalName aliases instead), so neither k8s_resource nor
# resource_deps reference them — host-side ports already serve those
# endpoints, and the gateway pod still resolves the same service names
# via the in-cluster ExternalName entries.
if SHARED_MODE:
    GATEWAY_DEPS = []
else:
    GATEWAY_DEPS = ['wsg-websocket-gateway-redis', 'wsg-websocket-gateway-dynamodb']

k8s_resource('wsg-websocket-gateway-gateway',
    port_forwards=[str(HOST_PORT_GATEWAY) + ':8080'],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)
if not SHARED_MODE:
    k8s_resource('wsg-websocket-gateway-redis',
        port_forwards=[str(HOST_PORT_REDIS) + ':6379'],
        labels=['infra'],
    )
    k8s_resource('wsg-websocket-gateway-dynamodb',
        port_forwards=[str(HOST_PORT_DYNAMODB) + ':8000'],
        labels=['infra'],
    )
k8s_resource('wsg-websocket-gateway-platform-api',
    port_forwards=[str(HOST_PORT_PLATFORM_API) + ':3001'],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)

# --- LVS SFU port forwards ---
# Frontend reads VITE_VIDEO_ENDPOINT=http://localhost:3901 (see frontend/.env)
# and connects to ws://localhost:3901/api/channels/.../ws for signaling.
# Media uses ICE-TCP on 40001 — must be 1:1 host:pod (mediasoup announced
# port == bound port; can't remap). UDP not forwarded — host→pod UDP rarely
# works on colima/k3d; browser publishes use the TCP candidate.
k8s_resource('lvs-sfu',
    port_forwards=[
        '3901:3001',
        '40001:40001',  # mediasoup ICE-TCP (subscriber + publisher fallback)
        # Note: Tilt's port_forwards are TCP-only. UDP forwarding via
        # kubectl is unreliable through colima; mediasoup falls back to
        # TCP automatically when UDP host→pod doesn't establish.
    ],
    labels=['app'],
)

# --- Frontend dev server (runs locally, not in K8s) ---
local_resource(
    'frontend-dev',
    serve_cmd='cd frontend && npm run dev',
    deps=['frontend/src', 'frontend/index.html'],
    labels=['app'],
    links=['http://localhost:15174'],
    auto_init=True,
)

# --- Claude Code OAuth credential extraction (macOS host only) ---
# The `claude-code` LLM provider in platform-api shells out to `claude -p`,
# which on Linux reads OAuth tokens from ~/.claude/.credentials.json. On
# macOS the same tokens live in Keychain instead. This local_resource
# extracts the Keychain entry once at tilt-up and writes the credentials
# into ./.tilt-claude/.credentials.json (gitignored). The Helm chart
# mounts that directory into the platform-api pod at /root/.claude. Run
# `tilt trigger claude-creds-extract` to refresh after token rotation.
local_resource(
    'claude-creds-extract',
    cmd='mkdir -p .tilt-claude && security find-generic-password -s "Claude Code-credentials" -w > .tilt-claude/.credentials.json && chmod 600 .tilt-claude/.credentials.json && echo "[claude-creds] extracted to .tilt-claude/.credentials.json"',
    labels=['setup'],
    auto_init=True,
)

# --- DynamoDB table setup (runs once after DynamoDB is ready) ---
# DDB_TABLE_PREFIX defaults to empty in standalone mode; values-shared-local.yaml
# sets it to "gateway_" so multiple projects can share one DynamoDB-local
# without table-name collisions. The setup script below interpolates the
# prefix into every create-table call.
local_resource(
    'dynamodb-setup',
    cmd='./scripts/setup-dynamodb.sh',
    env=(
        {'DDB_TABLE_PREFIX': 'gateway_'}
        if SHARED_MODE
        # Standalone mode: setup script targets the wsg DDB pod via the
        # unique host-side port-forward (default in the script is :8000,
        # which collides with sibling projects).
        else {'DYNAMODB_ENDPOINT': 'http://localhost:' + str(HOST_PORT_DYNAMODB)}
    ),
    resource_deps=[] if SHARED_MODE else ['wsg-websocket-gateway-dynamodb'],
    labels=['setup'],
)

# --- E2E test suite (manual trigger) ---
# Press "Trigger Update" in the Tilt UI to run. Manual-only because
# the full suite takes ~3-5 min and would otherwise run on every code
# change; the smoke variant is fast enough to run on demand after a
# cluster restart to verify the foundation is healthy.
#
# Reads from the live Tilt cluster (frontend:15174, gateway:18080,
# platform-api:13001, lvs-sfu:3901, DDB:18000, Redis:16379). Fake
# camera + dev JWT identity — no service mocks.
#
# Three variants exposed:
#   e2e-smoke  — 2 specs, ~17s — sanity check the harness works
#   e2e-calls  — all call + room scenarios, ~2-3 min
#   e2e-all    — full suite incl. recordings + presence + observability
#
# Resource deps ensure the cluster is fully up before smoke runs.
E2E_DEPS = [
    'wsg-websocket-gateway-gateway',
    'wsg-websocket-gateway-platform-api',
    'frontend-dev',
    'lvs-sfu',
]
local_resource(
    'e2e-smoke',
    cmd='cd e2e && npm test -- tests/smoke.spec.ts',
    resource_deps=E2E_DEPS,
    labels=['e2e'],
    trigger_mode=TRIGGER_MODE_MANUAL,
    auto_init=False,
)
local_resource(
    'e2e-calls',
    cmd='cd e2e && npm test -- tests/calls/ tests/rooms/',
    resource_deps=E2E_DEPS,
    labels=['e2e'],
    trigger_mode=TRIGGER_MODE_MANUAL,
    auto_init=False,
)
local_resource(
    'e2e-all',
    cmd='cd e2e && npm test',
    resource_deps=E2E_DEPS,
    labels=['e2e'],
    trigger_mode=TRIGGER_MODE_MANUAL,
    auto_init=False,
)
