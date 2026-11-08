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

# Build one image at a time. The gateway and platform-api images are both
# full `npm ci` + `tsc` builds; run concurrently inside an 8 GiB colima VM
# they exhaust it (measured 2026-09-11: 67 MB free, load 125 on 4 CPUs) and
# the kernel OOM-kills dockerd. Docker surfaces that as the *misleading*
# `getDigestFromBuildOutput: Docker is not responding. Maybe Docker is out
# of disk space?` — it is memory, not disk. Recovery needs a colima restart
# because the host docker.sock forward does not survive dockerd dying.
# Serializing costs wall-clock on a cold `tilt up` and nothing after that,
# since incremental rebuilds touch one image. Raise this only alongside
# `colima start --memory` (24 GiB was enough for two concurrent builds).
#
# This serializes IMAGES, not the stages inside one build: BuildKit ran the
# build stage's `npm ci` and the runtime stage's `npm ci --omit=dev` at once,
# and each github: dep with a build/prepare script spawns a nested full
# `npm install`. On a pin bump that was ~20 installs / ~7 GB and the kernel
# OOM-killed pods in the 12 GiB VM (NFR #88, #99, dmesg 2026-09-23 12:10Z).
# Both Dockerfiles now install once and prune for the runtime: a cold install
# peaks at ~3.8 GB (133 s, gateway), a source-only rebuild at ~0.5 GB with no
# npm process. Recommended VM: 12 GiB is enough for this project alone;
# 16 GiB when another project's Tilt or agent builds share the VM.
update_settings(max_parallel_updates=1)

# All workloads land in the `realtime-examples` namespace so multiple
# project Tilts can coexist on one colima cluster without collisions.
# Sibling projects (vnl-ads, live-streaming, etc.) own their own namespaces.
NAMESPACE = 'realtime-examples'

# Ensure the namespace exists before any Helm-rendered resource references it.
# (`k8s_namespace()` only sets a default for resources without one — it does
# NOT create the Namespace object itself.)
k8s_yaml(blob('''
apiVersion: v1
kind: Namespace
metadata:
  name: ''' + NAMESPACE + '''
  labels:
    app.kubernetes.io/part-of: realtime-examples
'''))

# --- Host-side port allocations ---
# Project-prefixed range (1xxxx) keeps wsg ports visually grouped and far
# from sibling projects' defaults. In-cluster Service/container ports are
# unchanged — only the host-facing port-forwards differ.
HOST_PORT_GATEWAY = 18080
HOST_PORT_PLATFORM_API = 13001
HOST_PORT_REDIS = 16379
HOST_PORT_DYNAMODB = 18000
HOST_PORT_MNS = 18001
# Host-facing forward of the in-cluster message-queue. Needed by the
# transcription-worker-host local_resource (host process → MQ long-poll).
HOST_PORT_MQ = 13910
# aws-agentcore/middleware running as a host process (Active now's cloud-
# compute authority — see the agentcore-middleware local_resource below).
# Confirmed free via `lsof -i tcp:14030` before picking it.
HOST_PORT_AGENTCORE_MIDDLEWARE = 14030
HOST_PORT_SPEECH = 14040

# Hostpath that LVS RecordingManager writes per-peer mp4 + transcript.json
# files to. Referenced both by the lvs-sfu local_resource (further down)
# AND by the transcription-worker k8s Deployment block. Define here so
# both consumers see the same value — Starlark is single-pass top-down,
# so this MUST be hoisted above the first reference.
LVS_RECORDINGS_DIR = os.getcwd() + '/.tilt-lvs-recordings'

# Hostpath for full-resolution pipeline image blobs written by the
# VolumeImageBlobStore in platform-api. Mirrors the LVS_RECORDINGS_DIR
# precedent above: host dir is auto-created (DirectoryOrCreate), mounted
# into the platform-api pod, and selected via IMAGE_BLOB_STORE=fs below.
# Avoids DDB's 350 KB item-size cap and requires no cloud SDK (no S3).
PIPELINE_IMAGES_DIR = os.getcwd() + '/.tilt-pipeline-images'

# Hostpath for chat/document attachment bytes (the gateway's fileupload
# FileBlobStore, FILEUPLOAD_BLOB_DIR). Without a mount the gateway wrote to
# the library default /var/lib/gateway-uploads, which the image never created
# and uid 1001 cannot mkdir under root-owned /var/lib: every PUT
# /api/uploads/:id was a 500 (EACCES) and every attachment send failed. On
# the host so an uploaded file survives the gateway pod being replaced (its
# file-uploads DDB row would otherwise outlive the bytes and 404).
GATEWAY_UPLOADS_DIR = os.getcwd() + '/.tilt-gateway-uploads'

# --- managed-nosql-store (MNS) ---
# DynamoDB wire-compatible local store. Runs alongside dynamodb-local
# for isolated store development. Application traffic stays on the same
# DynamoDB-local database for both gateway and platform-api; standalone
# MNS keeps item data in memory and cannot survive process restarts.
# Source lives at ~/Projects/managed-nosql-store — built independently
# of the gateway's build context.
docker_build(
    'managed-nosql-store',
    os.getenv('HOME', '/root') + '/Projects/managed-nosql-store',
    dockerfile=os.getenv('HOME', '/root') + '/Projects/managed-nosql-store/Dockerfile',
    ignore=[
        '.git',
        'test',
        'bench',
        'docs',
        'logs',
        'test-data',
        'scripts',
        'ops',
        'examples',
    ],
)

k8s_yaml(blob('''
apiVersion: apps/v1
kind: Deployment
metadata:
  name: managed-nosql-store
  namespace: ''' + NAMESPACE + '''
  labels:
    app: managed-nosql-store
spec:
  replicas: 1
  selector:
    matchLabels:
      app: managed-nosql-store
  template:
    metadata:
      labels:
        app: managed-nosql-store
    spec:
      containers:
        - name: managed-nosql-store
          image: managed-nosql-store
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8000
          env:
            - name: NODE_ENV
              value: production
            - name: DATA_DIR
              value: /var/lib/ddb/raft
            - name: BACKUP_DIR
              value: /var/lib/ddb/backups
          volumeMounts:
            - name: ddb-data
              mountPath: /var/lib/ddb
          # NFR #99: it had no requests/limits, so it was BestEffort — the
          # global OOM killer's first pick (18 OOMKilled restarts by
          # 2026-09-23 while builds exhausted the VM). Measured 26 Mi idle.
          resources:
            requests:
              cpu: 10m
              memory: 64Mi
            limits:
              memory: 256Mi
          readinessProbe:
            tcpSocket:
              port: 8000
            initialDelaySeconds: 3
            periodSeconds: 5
            failureThreshold: 5
      volumes:
        - name: ddb-data
          emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: managed-nosql-store
  namespace: ''' + NAMESPACE + '''
  labels:
    app: managed-nosql-store
spec:
  selector:
    app: managed-nosql-store
  ports:
    - port: 8000
      targetPort: 8000
  type: ClusterIP
'''))

k8s_resource('managed-nosql-store',
    port_forwards=[str(HOST_PORT_MNS) + ':8000'],
    labels=['infra'],
    resource_deps=[],
)

# --- transcription-worker (hangout-recording transcription pipeline) ---
# Python service that consumes MQ `transcription-jobs`, fetches per-peer
# mp4s from lvs-sfu, demuxes audio via ffmpeg, runs faster-whisper, merges
# segments by speaker (per-peer recording mode gives ground-truth speaker
# identity — no ML diarization needed), writes transcript.json, then
# publishes `transcription:transcript.ready` for the platform-api summary
# consumer.
#
# Source: ~/Projects/live-video-streaming/services/transcription-worker/
# Image pre-bakes the faster-whisper distil-large-v3 model (~2.5GB on disk)
# so cold-start is seconds rather than the ~30s HuggingFace fetch.
#
# CPU-only — colima/k3d has no GPU passthrough on macOS. Expect ~3-5x
# real-time on a 4-vCPU pod for distil-large-v3. Resource limits sized
# for the int8 model footprint plus ffmpeg headroom.
#
# OPT-IN since 2026-08-24: the whole pod path (image build included) is
# gated on TRANSCRIPTION_POD_REPLICAS != '0'. Default dev consumer is
# the transcription-worker-host local_resource further down
# (OpenSuperWhisper/Metal engine). Skipping the build by default matters:
# the model-bake image is ~2.5GB and its rebuilds are what pushed the
# colima VM into kubelet disk-pressure (which is ALSO how the pod's
# image got GC'd and the deployment stuck in ImagePullBackOff).
TRANSCRIPTION_POD_REPLICAS = os.getenv('TRANSCRIPTION_POD_REPLICAS', '0')

TRANSCRIPTION_POD_YAML = '''
apiVersion: apps/v1
kind: Deployment
metadata:
  name: transcription-worker
  namespace: ''' + NAMESPACE + '''
  labels:
    app: transcription-worker
spec:
  # Default 0: the host-side worker (transcription-worker-host
  # local_resource below, OpenSuperWhisper/Metal engine) is the dev
  # consumer. MQ gives at-most-once delivery per message (visibility
  # timeout), so running both would not double-process a message — but
  # it WOULD make the producing engine nondeterministic per recording.
  # Flip via `TRANSCRIPTION_POD_REPLICAS=1 tilt up` to use the
  # in-cluster faster-whisper path instead (first flip pays the
  # ~2.5GB model-bake image rebuild).
  replicas: ''' + TRANSCRIPTION_POD_REPLICAS + '''
  selector:
    matchLabels:
      app: transcription-worker
  template:
    metadata:
      labels:
        app: transcription-worker
    spec:
      containers:
        - name: transcription-worker
          image: transcription-worker
          imagePullPolicy: IfNotPresent
          resources:
            requests:
              cpu: "500m"
              memory: 1Gi
            limits:
              cpu: "2000m"
              memory: 4Gi
          env:
            - name: MQ_URL
              value: http://mq-message-queue:3000
            - name: MQ_JOBS_QUEUE
              value: transcription-job-queued
            - name: MQ_SUMMARIES_QUEUE
              value: transcription-transcript-ready
            - name: MQ_VISIBILITY_TIMEOUT
              value: "3600"
            - name: RECORDING_DESTINATION
              value: local
            - name: RECORDING_DIR
              value: /recordings
            # lvs-sfu is a local_resource (Node process on host), not a k8s
            # pod. Workers inside the cluster reach it via
            # host.docker.internal:3901 — k3d/colima forwards that to the
            # macOS host loopback.
            - name: LVS_BASE_URL
              value: http://host.docker.internal:3901
            - name: LVS_ADMIN_TOKEN
              value: admin
            - name: WHISPER_MODEL
              value: distil-large-v3
            - name: WHISPER_COMPUTE_TYPE
              value: int8
            - name: LOG_LEVEL
              value: INFO
          volumeMounts:
            # Share lvs-sfu's recording dir so the worker can write
            # transcript.json next to the per-peer mp4s, and so future
            # local-path reads (if we move off HTTP-fetch) work too.
            - name: recordings
              mountPath: /recordings
      volumes:
        - name: recordings
          hostPath:
            path: ''' + LVS_RECORDINGS_DIR + '''
            type: DirectoryOrCreate
'''

if TRANSCRIPTION_POD_REPLICAS != '0':
    docker_build(
        'transcription-worker',
        os.getenv('HOME', '/root') + '/Projects/live-video-streaming/services/transcription-worker',
        dockerfile=os.getenv('HOME', '/root') + '/Projects/live-video-streaming/services/transcription-worker/Dockerfile',
        ignore=[
            '.git',
            '__pycache__',
            '*.pyc',
            '*.pyo',
            '.pytest_cache',
            '.mypy_cache',
            'models',   # the model cache is volume-mounted in-cluster, not in the image context
            '.venv',
            'venv',
        ],
    )
    k8s_yaml(blob(TRANSCRIPTION_POD_YAML))
    k8s_resource('transcription-worker',
        labels=['app'],
        # mq must be up before we long-poll receive; managed-nosql-store
        # isn't strictly required (worker doesn't read DDB) but we sequence
        # it for clean startup ordering after the dependency cascade fix
        # for managed-nosql-store landed.
        resource_deps=['mq-message-queue'],
    )

# --- Replica / relay switch (NFR #177) ---
# Tilt re-applies the chart on every image build, so `kubectl scale` and
# `kubectl set env` overrides are undone within ~15 s. Set these through Tilt
# instead and every re-apply keeps them:
#   tilt args --port=11350 -- --gateway-replicas=2 --pipeline-relay=off
#   tilt args --port=11350 --clear                 # back to defaults (1, on)
# or a git-ignored tilt_config.json {"gateway-replicas": "2"}, or the env vars
# GATEWAY_REPLICAS / PLATFORM_REPLICAS / PIPELINE_RELAY when starting Tilt.
# Precedence: tilt args > tilt_config.json > env > default. Changing them
# reloads the Tiltfile (no image rebuild); the Deployments roll to the new shape.
config.define_string('gateway-replicas')
config.define_string('platform-replicas')
config.define_string('pipeline-relay')
TILT_CFG = config.parse()
GATEWAY_REPLICAS = TILT_CFG.get('gateway-replicas', os.getenv('GATEWAY_REPLICAS', '1'))
PLATFORM_REPLICAS = TILT_CFG.get('platform-replicas', os.getenv('PLATFORM_REPLICAS', '1'))
PIPELINE_RELAY = TILT_CFG.get('pipeline-relay', os.getenv('PIPELINE_RELAY', 'on')).lower()
if PIPELINE_RELAY not in ('on', 'off'):
    fail('pipeline-relay must be on or off, got ' + PIPELINE_RELAY)
if GATEWAY_REPLICAS != '1' or PLATFORM_REPLICAS != '1' or PIPELINE_RELAY != 'on':
    print('[tilt] NON-DEFAULT shape: gateway x' + GATEWAY_REPLICAS + ', platform-api x' +
          PLATFORM_REPLICAS + ', pipeline relay ' + PIPELINE_RELAY + ' (reset: tilt args --port=11350 --clear)')

# --- Bedrock-mode auto-detect ---
# Touch ~/.tilt-claude-bedrock on a Bedrock machine to opt the
# claude-code provider into Bedrock auth (CLAUDE_CODE_USE_BEDROCK=1 +
# inference-profile-ARN model translation). Subscription is the
# default. See k8s/helm/realtime-examples/values-bedrock-local.yaml.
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

# --- Sibling deps ---
# Gateway server + frontend depend on six sibling repos: realtime-modules,
# ui-components, distributed-core, event-catalog, service-runtime,
# message-queue. Dockerfiles install them from the github: pins declared in
# package.json (root + src/ + frontend/).
#
# Historical note (deleted 2026-05-28): this Tiltfile used to rsync each
# sibling into .<name>/ inside the gateway repo, then run
# scripts/normalize-rsynced-siblings.mjs to rewrite their package.json deps
# to file: refs. Side effects: 450MB+ of untracked siblings in the gateway
# root, and silent mutation of the sibling repos' tracked package.json /
# package-lock.json. See docs/runbooks/local-dev-with-sibling.md for the
# replacement workflow (npm link) and the audit decision log.
#
# Follow-up: ../platform-api/Dockerfile + ../message-queue/Dockerfile +
# ../live-video-streaming/Dockerfile still expect rsynced .<name>/ dirs in
# their own build contexts (they used to be populated by this Tiltfile).
# Those builds will fail until each sibling's Dockerfile is updated to pull
# from its own github: pins. Tracked as a follow-up — out of scope for this
# decomposition pass.

# --- Build gateway Docker image ---
# `ssh=['default']` forwards the host ssh-agent into the build so `npm install`
# can clone the private github: pins (ui-components, distributed-core). The
# Dockerfile uses RUN --mount=type=ssh on each install step. Make sure
# ssh-add -l shows your github key before running tilt up.
docker_build(
    'realtime-examples',
    '.',
    dockerfile='Dockerfile',
    ssh=['default'],
    # No live_update: runtime stage no longer carries the TypeScript toolchain
    # (compile happens in a builder stage). On src/ changes Tilt does a full
    # image rebuild — slower (~30s) but guarantees the deployed pod reflects
    # the committed source.
    #
    # Reliability note: when this rebuild fails (e.g. vite stage can't
    # resolve a sibling peer dep), Tilt does NOT roll back to the prior
    # image — the previously-built `realtime-examples:latest` keeps
    # serving and the resource UI shows runtimeStatus:ok while
    # updateStatus:error stays buried. To surface failures: watch the
    # Tilt UI for the red "Update failed" badge or run
    # `tilt --port=10350 logs --source=build wsg-realtime-examples-gateway`.
    # (Port was documented as 11350 here for months; `tilt up` actually
    # binds 10350, so the documented command failed with "connection
    # refused" and read as "Tilt is not running" rather than "wrong port".)
    #
    # A successful build is NOT evidence the pod changed. If nothing in the
    # image's inputs changed, every layer is a cache hit and Tilt redeploys
    # the SAME digest with updateStatus:ok. `tilt --port=10350 get uiresource
    # wsg-realtime-examples-gateway -o json` shows buildHistory; compare its
    # finishTime against `docker image inspect <img> --format '{{.Created}}'`.
    # If the image predates the build, no build actually produced it. See the
    # two-manifest warning in Dockerfile next to `COPY src/package*.json`.
    #
    # See the peer-dep rsync block above for the most recent silent-fail
    # we patched (Rollup couldn't find clsx from .ui-components/src/).
    #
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
    ssh=['default'],
    live_update=[
        sync('../platform-api/src', '/app/src'),
        run(
            # nice -n 19: tsc shares the container's CPU with the serving
            # process; at equal priority it starved /livez past the liveness
            # timeout (NFR #233).
            'cd /app && NODE_OPTIONS="--max-old-space-size=1024" ' +
            'nice -n 19 npx tsc --noCheck --project tsconfig.build.json 2>&1 || ' +
            '{ echo "##### [live-update] tsc FAILED — pod is still running prior dist/. ' +
            'Fix the syntax error or rebuild the image (touch Dockerfile). #####"; exit 0; }; ' +
            # NFR #65: record the source this dist/ now reflects. A pod that is
            # REPLACED boots the last built image, not this container; at boot
            # it compares that image's fingerprint with the host checkout
            # (mounted at /host-src below) and holds its cluster leases (sweep
            # leader, outbox drainer) until the replay of this update restarts
            # it on current code. Written only when tsc succeeded.
            'node dist/lib/buildFreshness.js src /app/.build-src-fingerprint || true; ' +
            # Restart the PROCESS, not the container — see the supervisor
            # CMD in ../platform-api/Dockerfile for why `kill 1` looped.
            'kill -TERM "$(cat /tmp/platform-api.pid)" || true',
            trigger=['../platform-api/src'],
        ),
    ],
    ignore=[
        'node_modules',
        'dist',
        '.git',
        '*/.git',
        '**/node_modules',
        # Tests are neither in the image nor worth a live update — and a
        # test file that lands in the sync set is replayed on every container
        # start: the update ends in `kill 1`, Tilt reads the restart as a
        # crash, rebuilds, redeploys, the pod restarts, and round it goes
        # (measured: a 25s build per container start, indefinitely).
        '**/__tests__',
        '**/*.test.ts',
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
    ssh=['default'],
    # node_modules is NOT ignored: ../message-queue/Dockerfile is a
    # prebuilt-artifacts image (`COPY dist` + `COPY node_modules`), so
    # excluding it from the context fails the build with
    # `"/node_modules": not found`. Same contract as managed-nosql-store
    # above. Operator must `npm install` in ../message-queue first.
    ignore=[
        'dist/admin',
        '.git',
        'coverage',
        'test',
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
        # This isolated local stack uses unsigned development callers.
        # Production MQ requires its service secret and caller allowlist.
        'extraEnv[0].name=NODE_ENV',
        'extraEnv[0].value=development',
        'podDisruptionBudget.enabled=false',
        'persistence.enabled=false',
    ],
))

# Host port-forward so host processes (transcription-worker-host, ad-hoc
# curl debugging of queue depths) can reach the MQ HTTP API. In-cluster
# consumers keep using the Service DNS name; this only adds a host route.
k8s_resource('mq-message-queue',
    port_forwards=[str(HOST_PORT_MQ) + ':3000'],
    labels=['infra'],
)

# --- LVS SFU runs on the host (Tilt local_resource), not in colima ---
# The SFU used to be a k8s Deployment inside colima with hostPort exposes
# for the mediasoup UDP/TCP RTC ports. That arrangement had three chronic
# pain points:
#   1. colima's `vz` virtualization doesn't forward UDP hostPort
#      reliably — multi-participant calls intermittently lost media
#      (transport-not-connected → 0-byte recording).
#   2. Every src/ change in ../live-video-streaming triggered a ~90s
#      Docker rebuild + pod replace.
#   3. mediasoup-worker native processes inside the pod didn't always
#      release UDP sockets on restart; conntrack/iptables stale entries
#      blocked the next bind.
#
# Running the SFU as a Tilt local_resource fixes all three: media uses
# host loopback (no NAT path), Node restart is ~1s, and we can wire
# `live_update`-style file watching (deps=) without Dockerfile changes.
#
# Reach paths after this change:
#   - Browser  → SFU       : http://localhost:3901 (direct, no port-fwd)
#   - platform-api (in k8s) → SFU : http://host.docker.internal:3901
#     (colima's vz networking injects this hostname into pod /etc/hosts,
#     resolving to host-gateway 192.168.5.2 which NATs back to the macOS
#     host. Verified working on colima-vz; for non-colima k8s, swap for
#     the cluster's host-gateway IP.)
#   - SFU → platform-api (webhook) : http://localhost:13001 (Tilt's
#     port-forward of the platform-api pod, reachable on host loopback)
#
# Port 3901 (not 3001): port 3001 inside the colima VM can shadow the
# host's :3001 when a stray docker container (e.g. orgiq-middleware
# from sibling-repo compose) binds it inside the VM. Pods hitting
# host.docker.internal:3001 then resolve to the in-VM service instead
# of the macOS host. 3901 avoids that collision class (the previous
# Tilt port-forward also used 3901:3001, so this preserves the
# host-port the frontend was already pointing at).
# LVS_RECORDINGS_DIR hoisted to the top of the file (next to HOST_PORT_*
# constants) so the transcription-worker Deployment block can reference it.

# --- Deploy Helm chart ---
# values-tilt-dev.yaml: mounts that only exist under Tilt (see host-src below).
HELM_VALUES = ['k8s/helm/realtime-examples/values-tilt-dev.yaml']
if SHARED_MODE:
    HELM_VALUES.append('k8s/helm/realtime-examples/values-shared-local.yaml')
if BEDROCK_MODE:
    HELM_VALUES.append('k8s/helm/realtime-examples/values-bedrock-local.yaml')

k8s_yaml(helm(
    'k8s/helm/realtime-examples',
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
        # pipeline-images hostPath — mirrors the LVS_RECORDINGS_DIR / transcription-worker
        # pattern: DirectoryOrCreate on the host, mounted read-write into the pod.
        # VolumeImageBlobStore writes full-res image files here (no DDB 350 KB cap,
        # no cloud SDK). Selected by IMAGE_BLOB_STORE=fs + IMAGE_BLOB_DIR below.
        'platformApi.extraVolumes[2].name=pipeline-images',
        'platformApi.extraVolumes[2].hostPath.path=' + PIPELINE_IMAGES_DIR,
        'platformApi.extraVolumes[2].hostPath.type=DirectoryOrCreate',
        # NFR #65: the host's platform-api source, read-only, so a replaced
        # pod can tell it booted a stale image (lib/buildFreshness.ts). The
        # mount itself lives in values-tilt-dev.yaml: helm --set on a list
        # index replaces the chart's default mounts with nulls.
        'platformApi.extraVolumes[3].name=host-src',
        'platformApi.extraVolumes[3].hostPath.path=' + os.path.abspath('../platform-api/src'),
        'platformApi.extraVolumes[3].hostPath.type=Directory',
        'platformApi.env.PLATFORM_HOST_SRC_DIR=/host-src',
        'gateway.extraVolumes[0].name=aws-creds',
        'gateway.extraVolumes[0].hostPath.path=' + os.getenv('HOME', '/root') + '/.aws',
        'gateway.extraVolumes[0].hostPath.type=DirectoryOrCreate',
        # Attachment bytes — see GATEWAY_UPLOADS_DIR. The mount is in
        # values-tilt-dev.yaml (a --set list index would null the defaults).
        'gateway.extraVolumes[1].name=gateway-uploads',
        'gateway.extraVolumes[1].hostPath.path=' + GATEWAY_UPLOADS_DIR,
        'gateway.extraVolumes[1].hostPath.type=DirectoryOrCreate',
        'gateway.env.FILEUPLOAD_BLOB_DIR=/var/lib/gateway-uploads',
        # MQ wiring — both gateway and platform-api talk to the in-cluster
        # message-queue Service. Without these, pipeline run events have no
        # delivery path → no live annotations in the pipeline UI. Both
        # configmaps render env keys from `.{gateway,platformApi}.env`.
        'gateway.env.MESSAGE_QUEUE_URL=http://mq-message-queue:3000',
        'platformApi.env.MESSAGE_QUEUE_URL=http://mq-message-queue:3000',
        # platform-api joins documents as a collaborator (the /doc pipeline's
        # read and apply steps) over the gateway's WebSocket. The client's
        # default is ws://localhost:18080 — the HOST port-forward, which does
        # not exist inside the pod — so every document step failed in ~150ms
        # with a refused connection whose AggregateError carried no message.
        'platformApi.env.GATEWAY_WS_URL=ws://wsg-realtime-examples-gateway:8080',
        # Vision steps use the Anthropic SDK transport against the local
        # Anthropic-compatible model server on the host (qwen3.6-35b,
        # multimodal). The SDK honours ANTHROPIC_BASE_URL; the key is a
        # placeholder the local server ignores. host.docker.internal is the
        # same hop the SFU and FLUX endpoints use. Set VISION_CLIENT=cli to
        # fall back to the Claude CLI spawn when that server is down.
        # Named for the vision client ONLY. As the plain ANTHROPIC_BASE_URL /
        # ANTHROPIC_API_KEY these reached every `claude -p` the pipelines
        # spawn as well, so with the vision server down the /doc plan step
        # dialed a dead port and hung for its whole 120s bound.
        'platformApi.env.VISION_CLIENT=anthropic',
        'platformApi.env.VISION_ANTHROPIC_BASE_URL=http://host.docker.internal:8080',
        'platformApi.env.VISION_ANTHROPIC_API_KEY=local',
        # image:generate → self-hosted FLUX.2-klein server (Bedrock has no
        # active image-output model). The SSM port-forward lands on the
        # host's loopback:22002; the pod reaches the host via
        # host.docker.internal (same hop as the SFU above). Setting this
        # auto-selects the FLUX provider in ImageGenClientFactory. Inert
        # when the tunnel is down (the EC2 box auto-terminates on a timer).
        # Port follows whatever local port the SSM forward binds for the
        # current FLUX box (22002 for the klein-9b box i-07de7689a5acc85c4).
        'platformApi.env.FLUX_ENDPOINT_URL=http://host.docker.internal:22002',
        # image:upscale → self-hosted stable-diffusion-x4-upscaler box,
        # reached over its own SSM forward (local 22004 → box remote 22002).
        # Setting this makes ImageUpscaleStepHandler use the self-hosted
        # client. Inert when the tunnel/box is down.
        'platformApi.env.UPSCALE_ENDPOINT_URL=http://host.docker.internal:22004',
        # Pipeline events in event-catalog are declared transport='signal'
        # (Redis pub/sub). With this flag, gateway runs the Redis-side
        # pipeline-relay alongside MQ, so the events actually reach WS clients.
        # Without it the gateway only polls MQ and the signal events go
        # unread → no live annotations in the pipeline UI.
        # Off only via the replica/relay switch above (MQ-only measurements).
        'gateway.env.PIPELINE_USE_REDIS_RELAY=' + ('true' if PIPELINE_RELAY == 'on' else 'false'),
        'gateway.replicaCount=' + GATEWAY_REPLICAS,
        'platformApi.replicaCount=' + PLATFORM_REPLICAS,
        # Keep the local Active now UI backed by the live work-graph routes.
        # Cursor secrets must be at least 32 bytes; this is a dev-only value.
        'gateway.env.ACTIVE_NOW_WORK_GRAPH_ENABLED=true',
        'platformApi.env.ACTIVE_NOW_WORK_GRAPH_ENABLED=true',
        'gateway.env.WORK_GRAPH_CURSOR_SECRET=local-dev-work-graph-cursor-secret-2026',
        'platformApi.env.WORK_GRAPH_CURSOR_SECRET=local-dev-work-graph-cursor-secret-2026',
        # Compute authority for terminal/compute-backed Active now efforts
        # (e.g. "Coverage checks"). platform-api asks this URL before
        # disclosing a `terminal` node and fails closed without it — see
        # DynamoSourceAclAdapter.authorizeRef in platform-api's
        # src/work-graph/runtime.ts. The authority is aws-agentcore's
        # middleware (the `agentcore-middleware` local_resource below), which
        # platform-api (running inside colima k8s) reaches via
        # host.docker.internal, same pattern as VIDEO_API_URL/UPSCALE_ENDPOINT_URL
        # below. No separate shared secret needed: platform-api signs with
        # SERVICE_AUTH_SECRET (falls back from WORK_GRAPH_SERVICE_AUTH_SECRET,
        # unset here), which is already the same
        # "local-dev-service-auth-secret-0123456789" the middleware is started with.
        'platformApi.env.WORK_GRAPH_COMPUTE_SOURCE_URL=http://host.docker.internal:' + str(HOST_PORT_AGENTCORE_MIDDLEWARE),
        # Where platform-api reaches the middleware's /internal/devbox router:
        # the agent-core microVM session a `runtime: 'devbox'` agent step runs
        # in, and the box /api/agent-loops/:runId/tail streams from. Same
        # process and same signed envelope as the compute-source above —
        # platform-api defaults this to WORK_GRAPH_COMPUTE_SOURCE_URL, and it
        # is set explicitly here so `tilt` shows which URL the lab is on
        # without anyone having to know the fallback.
        'platformApi.env.AGENTCORE_DEVBOX_URL=http://host.docker.internal:' + str(HOST_PORT_AGENTCORE_MIDDLEWARE),
        'gateway.env.WORK_GRAPH_GATEWAY_CREDENTIAL_ID=local-gateway-tilt',
        # LVS proxy — platform-api (in colima k8s) POSTs /api/video/sessions
        # to the host-side SFU. The cluster-internal DNS name `lvs-sfu` is
        # gone (no k8s Service for the SFU anymore); use the colima VM's
        # host-gateway address instead. See the SFU-on-host comment block
        # above for the full rationale.
        'platformApi.env.VIDEO_API_URL=http://host.docker.internal:3901',
        # Browser-reachable LVS URL. Browser is on the host, so it hits
        # the SFU at loopback:3901 directly (no Tilt port-forward needed).
        'platformApi.env.VIDEO_PUBLIC_URL=http://localhost:3901',
        'platformApi.env.VIDEO_ADMIN_TOKEN=admin',
        # Speech engine for the call-transcription pipeline's transcribe
        # step. The pod is Alpine and the engine is a macOS app, so the step
        # cannot exec it in-pod (every real recording's transcription
        # dead-lettered on ENOENT and the row sat on "processing" forever).
        # `speech-host` below wraps the operator's OpenSuperWhisper CLI
        # behind HTTP on the host. Unset → the step execs SPEECH_CLI itself.
        'platformApi.env.SPEECH_URL=http://host.docker.internal:' + str(HOST_PORT_SPEECH),
        # LVS recording webhook — shared HMAC secret between LVS
        # (dispatcher) and platform-api (receiver). Dev-only fixed
        # value; rotate via secrets in prod.
        'platformApi.env.LVS_WEBHOOK_SECRET=dev-lvs-webhook-secret',
        # Bootstrap config — on platform-api start, register a global
        # webhook subscription with LVS so recording.completed events
        # land at /hooks/lvs/recording. Idempotent (subscription IDs
        # tracked in Redis to survive restarts). The URL is the SFU's
        # view of platform-api: SFU runs on the host, so platform-api
        # is at host-loopback:13001 (Tilt's port-forward of the pod).
        'platformApi.env.LVS_WEBHOOK_BOOTSTRAP_URL=http://localhost:13001/hooks/lvs/recording',
        # Expand ENABLED_SERVICES — chart default omits call/room/activity/
        # social/document-events/ingest. Without 'call' the hangout invite
        # signaling path is dropped and the callee never sees an incoming-call
        # popup. 'room' is the slug-addressed room-occupancy service; the
        # validator already accepts room:* lobby messages, but the WS
        # session/connected frame only advertises services listed here, so
        # client introspection (capability negotiation) needs 'room' present.
        'gateway.env.ENABLED_SERVICES=chat\\,presence\\,cursor\\,reaction\\,crdt\\,pipeline\\,call\\,room\\,activity\\,social\\,document-events\\,ingest\\,subscribe\\,fileupload\\,notification',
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
        # Use the chart's DYNAMODB_ENDPOINT, exactly as the gateway does.
        # LOCAL_DDB_ENDPOINT is an unconditional override, NOT failover.
        # Pointing only the API at standalone MNS split documents across
        # stores and lost the API's tables whenever that process restarted.
        'platformApi.env.LOCAL_DDB_ENDPOINT=',
        # Image blob storage — selects VolumeImageBlobStore (fs-backed) so
        # full-resolution pipeline images are written to the hostPath volume
        # mounted at /var/lib/pipeline-images (see extraVolumes[2] above).
        # Bypasses DDB's 350 KB item-size cap with no cloud SDK dependency.
        # Mirrors the LVS_RECORDINGS_DIR / transcription-worker precedent.
        'platformApi.env.IMAGE_BLOB_STORE=fs',
        'platformApi.env.IMAGE_BLOB_DIR=/var/lib/pipeline-images',
        # DynamoDB Local never enforces TTL: the outbox drainer deletes
        # PROCESSED social-outbox rows whose ttl has passed, as AWS would
        # (every 10 min, counts logged; never in production). NFR #73.
        'platformApi.env.LOCAL_TTL_SWEEP=true',
        # Dev load probes (audit-rollup-probe etc., ~2.2k runs/day) keep their
        # run rows and audit rows 6 h instead of 30 d. Unset in production.
        # NFR #226.
        'platformApi.env.PIPELINE_PROBE_RUN_PREFIXES=audit-',
        'platformApi.env.PIPELINE_PROBE_RUN_RETENTION_HOURS=6',
        # The local DynamoDB file lives on the node (in the colima/k3s VM),
        # so a pod replacement — any chart change to it — keeps every table.
        # NFR #73; before this a heap-flag change wiped the database.
        'dynamodb.dataHostPath=/var/lib/realtime-examples/dynamodb-local',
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
    GATEWAY_DEPS = ['wsg-realtime-examples-redis', 'wsg-realtime-examples-dynamodb', 'managed-nosql-store']

# :18080 and :13001 are NOT Tilt port_forwards — see "Stable local ports" below.
k8s_resource('wsg-realtime-examples-gateway',
    links=[link('http://localhost:' + str(HOST_PORT_GATEWAY) + '/health', 'gateway :' + str(HOST_PORT_GATEWAY))],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)
if not SHARED_MODE:
    k8s_resource('wsg-realtime-examples-redis',
        port_forwards=[str(HOST_PORT_REDIS) + ':6379'],
        labels=['infra'],
    )
    k8s_resource('wsg-realtime-examples-dynamodb',
        port_forwards=[str(HOST_PORT_DYNAMODB) + ':8000'],
        labels=['infra'],
    )
k8s_resource('wsg-realtime-examples-platform-api',
    links=[link('http://localhost:' + str(HOST_PORT_PLATFORM_API) + '/health', 'platform-api :' + str(HOST_PORT_PLATFORM_API))],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)

# --- Stable local ports (NFR #12, #99) ---
# The browser talks to the gateway and platform-api directly on :18080 / :13001
# (VITE_WS_URL, VITE_PLATFORM_API_URL). Tilt's own port_forwards bind to one pod
# and were not re-bound when that pod was replaced: the listener stayed open with
# a dead forwarder behind it and the whole UI went down until the Tilt daemon was
# restarted (which also rebuilds both images — the #88 OOM mechanism). These
# supervised forwards re-point at a live pod on every replacement — they switch
# as soon as the old pod starts terminating, restart kubectl if it exits, and
# restart a forward whose port stops answering. No resource_deps: the loop waits
# for a Ready pod itself, so a failed first build cannot strand the port.
# Verified 2026-09-23: gateway and platform pods replaced with no Tilt restart;
# see docs/design/nfr/active-now-and-decks.md #99 for the measured gaps.
STABLE_PF_SELECTOR = 'app.kubernetes.io/instance=wsg,app.kubernetes.io/name=realtime-examples,app.kubernetes.io/component='
local_resource(
    'port-gateway',
    serve_cmd='scripts/dev/stable-port-forward.sh %s %sgateway %d 8080 /ready' % (NAMESPACE, STABLE_PF_SELECTOR, HOST_PORT_GATEWAY),
    links=[link('http://localhost:' + str(HOST_PORT_GATEWAY) + '/health', 'gateway :' + str(HOST_PORT_GATEWAY))],
    labels=['app'],
)
local_resource(
    'port-platform-api',
    serve_cmd='scripts/dev/stable-port-forward.sh %s %splatform-api %d 3001 /health' % (NAMESPACE, STABLE_PF_SELECTOR, HOST_PORT_PLATFORM_API),
    links=[link('http://localhost:' + str(HOST_PORT_PLATFORM_API) + '/health', 'platform-api :' + str(HOST_PORT_PLATFORM_API))],
    labels=['app'],
)

# --- LVS SFU as host process (replaces the old k8s_resource + port-fwds) ---
# Runs `node src/server.js` from ../live-video-streaming directly on the
# host. Tilt manages the lifecycle: `serve_cmd` is a long-running process
# Tilt restarts on SIGTERM when src/ deps change. `deps=` is the file
# watch set — Tilt does not auto-restart on those, it just shows them in
# the resource UI, so changes here still require manually triggering a
# restart from the Tilt sidebar.
#
# MEDIASOUP_WORKERS=2 caps the mediasoup-worker C++ subprocess count.
# Default is os.cpus().length (8-12 on M-series) which is overkill for
# dev and starves other Tilt resources of CPU when a call spins up.
local_resource(
    'lvs-sfu',
    serve_cmd=' '.join([
        'cd ../live-video-streaming',
        '&&', 'mkdir -p', LVS_RECORDINGS_DIR,
        '&&',
        'PORT=3901',
        'ADMIN_TOKEN=admin',
        # Cognito JWT validation — SFU's /api/sessions auth middleware
        # rejects with 500 auth_config_error when COGNITO_USER_POOL_ID is
        # unset. Mirror the pool the frontend uses (see frontend/.env) so
        # the same JWT that authenticates platform-api also authenticates
        # the LVS proxy hop. Region defaults to us-east-1 in the middleware.
        'COGNITO_USER_POOL_ID=us-east-1_1cBzDswEa',
        'COGNITO_REGION=us-east-1',
        # Local-dev auth bypass — the frontend's `useAuth` mints dev tokens
        # with `alg: 'none'` (see frontend/src/hooks/useAuth.ts:mintDevIdentity)
        # so the SFU's cognitoAuth rejects them with 401 "alg not allowed".
        # platform-api uses SKIP_AUTH=true for the same reason. LVS ships
        # an analogous `LVS_AUTH_BYPASS` env (see src/middleware/cognito-auth.js)
        # that is hard-gated to non-production; setting it lets dev tokens
        # through while preserving cognito-auth in any deployed env.
        'LVS_AUTH_BYPASS=true',
        'NODE_ENV=development',
        'WEBHOOK_HMAC_SECRET=dev-lvs-webhook-secret',
        'SEED_NODES=',
        'IS_DASHBOARD=true',
        'REDIS_URL=redis://localhost:' + str(HOST_PORT_REDIS),
        # Per-worker port layout (2026-06-02 WorkerPool fix): worker N
        # binds UDP=MEDIASOUP_RTC_PORT+N and TCP=MEDIASOUP_RTC_TCP_PORT+N.
        # With MEDIASOUP_WORKERS=2 we MUST keep the two bases at least 2
        # ports apart so no UDP port aliases a sibling worker's TCP port.
        # Old layout (UDP=40000 / TCP=40001) collided at worker 1 and
        # silently produced TCP-only answer SDPs. New gap: 10 ports.
        'MEDIASOUP_RTC_PORT=40000',
        'MEDIASOUP_ANNOUNCED_IP=127.0.0.1',
        'MEDIASOUP_RTC_TCP_PORT=40010',
        'MEDIASOUP_ANNOUNCED_IP_TCP=127.0.0.1',
        'MEDIASOUP_RTC_TCP_PORT_PER_POD=false',
        'MEDIASOUP_WORKERS=2',
        # 2026-08-21: UDP loopback works again (validated: sustained 3Mbps
        # 720p WHIP→WHEP on 127.0.0.1 UDP). The June "worker ignores ICE on
        # UDP loopback" note and the frozen-tile symptom were actually the
        # WHEP header-extension-ID mismatch fixed in lvs
        # src/api/channels/whep.js (adaptRtpCapabilitiesToOffer) — transport
        # protocol was never the culprit.
        'ENABLE_UDP=true',
        # DEBUG=mediasoup:* REMOVED 2026-06-03 — Agent 3 finding: the C++
        # worker's debug-level logging saturates the worker↔node IPC pipe
        # (~10k log lines/sec under media flow). The same pipe carries
        # transport-cc / REMB feedback to mediasoup's BWE estimator, so
        # debug logging delays BWE feedback → outgoing bitrate collapses
        # to a trickle → 18-30s buffering before video appears. Re-enable
        # only for short diagnostic windows, not for normal dev work.
        'MESH_ANNOUNCED_IP=127.0.0.1',
        'RECORDING_DIR=' + LVS_RECORDINGS_DIR,
        'RECORDING_MIN_FREE_GB=0.5',
        'WEBHOOK_FORMAT=bare',
        # 2026-08-24 — dev opt-in: the `dm` recording profile ships
        # transcribe:false, so DM calls never queued transcription jobs.
        # This flag makes LVS apply the profile's sanctioned
        # `transcribe` override for dm: lobbies so DM recordings get
        # transcripts (the operator-requested feature; the e2e gate
        # dm-recording-transcript.spec.ts depends on it).
        'LVS_DM_TRANSCRIBE=true',
        'node src/server.js',
    ]),
    deps=[
        '../live-video-streaming/src',
        '../live-video-streaming/packages/lvs-client/src',
        '../live-video-streaming/packages/lvs-react/src',
    ],
    labels=['app'],
    links=[
        'http://localhost:3901/api/health',
    ],
    # Depend on host-side Redis port-forward being up. Without it the
    # SFU's redis client throws ECONNREFUSED on boot.
    resource_deps=[] if SHARED_MODE else ['wsg-realtime-examples-redis'],
    readiness_probe=probe(
        period_secs=2,
        initial_delay_secs=1,
        http_get=http_get_action(host='localhost', port=3901, path='/api/health'),
    ),
)

# --- Transcription worker as host process (OpenSuperWhisper engine) ---
# Mirrors the lvs-sfu local_resource pattern: same Python worker code the
# k8s Deployment runs, but as a host process so it can shell out to the
# operator's OpenSuperWhisper.app (Metal-accelerated whisper.cpp,
# ggml-large-v3-turbo — ~18s/leg vs minutes for CPU faster-whisper).
#
# Engine seam: TRANSCRIPTION_ENGINE=opensuperwhisper selects the host
# binary; the k8s pod (replicas 0 by default, above) stays on
# faster-whisper. IMPORTANT: OPENSUPERWHISPER_BIN must be the full
# app-bundle path — the brew shim at /opt/homebrew/bin/opensuperwhisper
# is broken (bundle resources don't resolve → contextInitializationFailed).
#
# The venv holds only the light worker deps (httpx/structlog/ulid —
# faster-whisper is lazily imported and never needed on this path).
# Bootstrap is idempotent and runs inside serve_cmd so a fresh checkout
# self-heals.
TRANSCRIPTION_WORKER_DIR = os.getenv('HOME', '/root') + '/Projects/live-video-streaming/services/transcription-worker'
local_resource(
    'transcription-worker-host',
    serve_cmd=' '.join([
        'cd', TRANSCRIPTION_WORKER_DIR,
        '&&', '([ -x .venv/bin/python ] || python3 -m venv .venv)',
        '&&', '.venv/bin/pip install -q httpx==0.27.2 structlog==24.4.0 python-ulid==3.0.0',
        '&&',
        'MQ_URL=http://localhost:' + str(HOST_PORT_MQ),
        'RECORDING_DESTINATION=local',
        'RECORDING_DIR=' + LVS_RECORDINGS_DIR,
        'LVS_BASE_URL=http://localhost:3901',
        'LVS_ADMIN_TOKEN=admin',
        'TRANSCRIPTION_ENGINE=opensuperwhisper',
        'OPENSUPERWHISPER_BIN=/Applications/OpenSuperWhisper.app/Contents/MacOS/opensuperwhisper',
        'LOG_LEVEL=INFO',
        '.venv/bin/python -m src.worker',
    ]),
    deps=[
        TRANSCRIPTION_WORKER_DIR + '/src',
    ],
    labels=['app'],
    # MQ port-forward must be live before the long-poll loop starts;
    # lvs-sfu ordering keeps startup logs sane (jobs only exist after
    # recordings finalize anyway).
    resource_deps=['mq-message-queue'],
)

# --- Media walker as a host process (manual) ---
# The catalog's host half: the drive is on the host and platform-api is in a
# pod, so hashing, EXIF, dhash and thumbnails happen here and only probes
# cross into the cluster. Manual: it walks whatever MEDIA_ROOT names, and a
# 4 TB walk is not something to start on every `tilt up`. Resumable via its
# state file, so re-triggering continues rather than restarts.
#   MEDIA_ROOT=/Volumes/nvme/Photos tilt trigger media-walker-host
# --- Speech engine as host process (OpenSuperWhisper behind HTTP) ---
#
# The other end of platform-api's SPEECH_URL (see the helm env above):
# platform-api/scripts/speech-server.mjs takes the composed recording over
# HTTP and answers with the CLI's whisper JSON. Same engine and bundle path
# as transcription-worker-host; that worker's MQ job flow is the pre-pipeline
# path and platform-api no longer feeds it — this is what the
# call-transcription pipeline actually uses in dev.
local_resource(
    'speech-host',
    serve_cmd=' '.join([
        'cd ' + os.getenv('HOME', '/root') + '/Projects/platform-api',
        '&&', '(lsof -ti tcp:' + str(HOST_PORT_SPEECH) + ' | xargs kill -9 2>/dev/null || true)',
        '&&',
        'PORT=' + str(HOST_PORT_SPEECH),
        'SPEECH_CLI=/Applications/OpenSuperWhisper.app/Contents/MacOS/opensuperwhisper',
        'node scripts/speech-server.mjs',
    ]),
    readiness_probe=probe(
        http_get=http_get_action(host='localhost', port=HOST_PORT_SPEECH, path='/health'),
        period_secs=5,
    ),
    labels=['app'],
)

MEDIA_ROOT = os.getenv('MEDIA_ROOT', '')
local_resource(
    'media-walker-host',
    cmd=' '.join([
        'cd', os.getenv('HOME', '/root') + '/Projects/platform-api',
        '&&', 'node scripts/media-walker.mjs',
        '--root', '"' + MEDIA_ROOT + '"' if MEDIA_ROOT else '',
        '--api', 'http://127.0.0.1:' + str(HOST_PORT_PLATFORM_API),
    ]),
    resource_deps=['wsg-realtime-examples-platform-api'],
    labels=['app'],
    trigger_mode=TRIGGER_MODE_MANUAL,
    auto_init=False,
)

# --- aws-agentcore middleware as a host process (Active now compute authority) ---
# Provides platform-api's WORK_GRAPH_COMPUTE_SOURCE_URL: the compute-source
# ACL platform-api asks before disclosing a `terminal` (cloud-compute) node in
# an Active now effort, e.g. the "Coverage checks" effort's cloud terminal
# (see DynamoSourceAclAdapter.authorizeRef in platform-api's
# src/work-graph/runtime.ts — it fails closed without this). Runs the same
# offline, zero-AWS config as its own `npm run dev:mock` script (Aurora,
# AgentCore, Cognito all mocked/disabled, so no AWS credentials needed
# locally), plus WORK_GRAPH_ORGANIZATION_ID (must match the seed scripts'
# `--org` / `WORK_GRAPH_ORG`, default 'dev-org') and SERVICE_AUTH_SECRET so
# the signed envelope platform-api sends verifies. No new shared secret: this
# is the same "local-dev-service-auth-secret-0123456789" literal already in
# k8s/helm/realtime-examples/values.yaml, which platform-api falls back to
# when WORK_GRAPH_SERVICE_AUTH_SECRET is unset (which it is, here).
#
# scripts/seed-active-now-compute.mjs registers the one fleet box this
# authority needs to answer about the seeded "Coverage checks" terminal.
local_resource(
    'agentcore-middleware',
    serve_cmd=' '.join([
        'cd ' + os.getenv('HOME', '/root') + '/Projects/aws-agentcore/middleware',
        '&&', '(lsof -ti tcp:' + str(HOST_PORT_AGENTCORE_MIDDLEWARE) + ' | xargs kill -9 2>/dev/null || true)',
        '&&',
        'PORT=' + str(HOST_PORT_AGENTCORE_MIDDLEWARE),
        'MOCK_PERSIST_PAIRINGS=1',
        'DEV_OFFLINE=true',
        'MOCK_AURORA=true',
        'MOCK_AGENTCORE=true',
        'MOCK_GUARDRAILS=true',
        'MOCK_CLOUDWATCH=true',
        'POLICY_STORE_ID=',
        'SESSION_SIGNING_SECRET_ARN=',
        'COGNITO_USER_POOL_ID=',
        'COGNITO_CLIENT_ID=',
        'COGNITO_CLIENT_SECRET=',
        'COGNITO_DOMAIN=',
        'COGNITO_CALLBACK_URL=',
        'NODE_ENV=development',
        'AUTH_DEMO_MODE=true',
        'WORK_GRAPH_ORGANIZATION_ID=dev-org',
        'SERVICE_AUTH_SECRET=local-dev-service-auth-secret-0123456789',
        'npx tsx src/index.ts',
    ]),
    deps=[os.getenv('HOME', '/root') + '/Projects/aws-agentcore/middleware/src'],
    labels=['app'],
    links=['http://localhost:' + str(HOST_PORT_AGENTCORE_MIDDLEWARE) + '/health'],
    auto_init=True,
    readiness_probe=probe(
        period_secs=2,
        initial_delay_secs=1,
        http_get=http_get_action(host='localhost', port=HOST_PORT_AGENTCORE_MIDDLEWARE, path='/health'),
    ),
)

# --- Frontend dev server (runs locally, not in K8s) ---
local_resource(
    'frontend-dev',
    # Kill whatever Vite is already on the port before starting: a repin of a
    # git-pinned library leaves the old process serving the old dist from its
    # module cache, and `tilt trigger` alone does not restart a serve_cmd
    # that is still running. Dropping the pre-bundle cache with it is what
    # makes a repinned dependency actually load.
    serve_cmd='cd frontend && (lsof -ti tcp:15174 | xargs kill -9 2>/dev/null || true) && rm -rf node_modules/.vite && npm run dev',
    # The lockfile is a dep so a repin (package.json / package-lock.json
    # change) restarts the server on its own.
    deps=['frontend/src', 'frontend/index.html', 'frontend/package.json', 'frontend/package-lock.json'],
    labels=['app'],
    links=['http://localhost:15174'],
    auto_init=True,
)

# --- Claude Code OAuth credential extraction (macOS host only) ---
# The `claude-code` LLM provider in platform-api shells out to `claude -p`,
# which on Linux reads OAuth tokens from ~/.claude/.credentials.json. On
# macOS the same tokens live in Keychain instead. This local_resource
# extracts the Keychain entry once at tilt-up and writes the credentials
# into ./.tilt-claude/.credentials.json (gitignored). It also copies the
# host's ~/.claude.json (user-config file required by newer CLI versions)
# into ./.tilt-claude/.claude.json. The Helm chart mounts the directory
# at /root/.claude and also subPath-mounts .claude.json to /root/.claude.json.
# Run `tilt trigger claude-creds-extract` to refresh after token rotation.
local_resource(
    'claude-creds-extract',
    cmd='mkdir -p .tilt-claude && security find-generic-password -s "Claude Code-credentials" -w > .tilt-claude/.credentials.json && chmod 600 .tilt-claude/.credentials.json && cp "$HOME/.claude.json" .tilt-claude/.claude.json && chmod 600 .tilt-claude/.claude.json && echo "[claude-creds] extracted credentials + .claude.json to .tilt-claude/"',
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
        # Bootstrap the application's shared DynamoDB-local store plus
        # the separate MNS development instance. Neither application
        # service depends on the lifetime of MNS's in-memory tables.
        else {'DYNAMODB_ENDPOINTS': 'http://localhost:' + str(HOST_PORT_DYNAMODB)
                                    + ',http://localhost:' + str(HOST_PORT_MNS)}
    ),
    resource_deps=([] if SHARED_MODE else ['wsg-realtime-examples-dynamodb'])
                  + (['managed-nosql-store'] if not SHARED_MODE else []),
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
    'wsg-realtime-examples-gateway',
    'wsg-realtime-examples-platform-api',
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
