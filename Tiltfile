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
HOST_PORT_SOCIAL_API = 13001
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

# --- Build gateway Docker image ---
docker_build(
    'websocket-gateway',
    '.',
    dockerfile='Dockerfile',
    ssh='default',
    live_update=[
        # Sync server source files into running container
        sync('./src', '/app'),
        # Restart node process when server files change
        run('kill -HUP 1 || true', trigger=['./src']),
    ],
    ignore=[
        'frontend/node_modules',
        'node_modules',
        '.planning',
        'k8s',
        'test',
        'lib',
        'bin',
        'cdk.json',
        'cdk-outputs.json',
        '.git',
    ],
)

# --- Build social-api Docker image ---
docker_build(
    'social-api',
    './social-api',
    dockerfile='social-api/Dockerfile',
    ssh='default',
    live_update=[
        sync('./social-api/src', '/app/src'),
        # NODE_OPTIONS bumps the V8 heap so tsc can fit (default ~256MB OOMs
        # on the full social-api type graph). The wrapper makes tsc failure
        # loud — without it `|| true` silently swallows compile errors and
        # the pod keeps running stale dist/ code without any indication.
        # `exit 0` keeps Tilt's live_update green so partial syncs stay valid;
        # the bold marker is what the operator looks for when "the pod isn't
        # picking up my edits."
        run(
            # `--noCheck` skips type-checking (transpile-only). TS 5.6+
            # feature; trims tsc's heap from ~1.5GB to ~150MB so it fits
            # alongside the running social-api process inside the pod's
            # 2Gi limit. Type errors are caught by the IDE; production
            # builds via the Dockerfile still run full tsc.
            #
            # `kill 1` (SIGTERM) instead of `kill -HUP 1`: the container's
            # PID 1 is plain `node dist/index.js`, which ignores SIGHUP.
            # SIGTERM exits cleanly, kubelet restarts the container, the
            # new process picks up the freshly-compiled dist/. ~3-5s of
            # downtime, reliable every time.
            'cd /app && NODE_OPTIONS="--max-old-space-size=1024" ' +
            'npx tsc --noCheck --project tsconfig.build.json 2>&1 || ' +
            '{ echo "##### [live-update] tsc FAILED — pod is still running prior dist/. ' +
            'Fix the syntax error or rebuild the image (touch Dockerfile). #####"; exit 0; }; ' +
            'kill 1 || true',
            trigger=['./social-api/src'],
        ),
    ],
    ignore=[
        'node_modules',
        'dist',
        '.git',
    ],
)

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
        'socialApi.extraVolumes[0].name=claude-creds',
        'socialApi.extraVolumes[0].hostPath.path=' + os.getcwd() + '/.tilt-claude',
        'socialApi.extraVolumes[0].hostPath.type=DirectoryOrCreate',
        'socialApi.extraVolumes[1].name=aws-creds',
        'socialApi.extraVolumes[1].hostPath.path=' + os.getenv('HOME', '/root') + '/.aws',
        'socialApi.extraVolumes[1].hostPath.type=DirectoryOrCreate',
        'gateway.extraVolumes[0].name=aws-creds',
        'gateway.extraVolumes[0].hostPath.path=' + os.getenv('HOME', '/root') + '/.aws',
        'gateway.extraVolumes[0].hostPath.type=DirectoryOrCreate',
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
k8s_resource('wsg-websocket-gateway-social-api',
    port_forwards=[str(HOST_PORT_SOCIAL_API) + ':3001'],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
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
# The `claude-code` LLM provider in social-api shells out to `claude -p`,
# which on Linux reads OAuth tokens from ~/.claude/.credentials.json. On
# macOS the same tokens live in Keychain instead. This local_resource
# extracts the Keychain entry once at tilt-up and writes the credentials
# into ./.tilt-claude/.credentials.json (gitignored). The Helm chart
# mounts that directory into the social-api pod at /root/.claude. Run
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
