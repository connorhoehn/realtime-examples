# WebSocket Gateway - Local K8s Development with Tilt
# Usage: colima start --kubernetes && tilt up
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
k8s_namespace('websocket-gateway')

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
        run('cd /app && npx tsc && kill -HUP 1 || true', trigger=['./social-api/src']),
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

k8s_yaml(helm(
    'k8s/helm/websocket-gateway',
    name='wsg',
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
    port_forwards=['8080:8080'],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)
if not SHARED_MODE:
    k8s_resource('wsg-websocket-gateway-redis',
        port_forwards=['6379:6379'],
        labels=['infra'],
    )
    k8s_resource('wsg-websocket-gateway-dynamodb',
        port_forwards=['8000:8000'],
        labels=['infra'],
    )
k8s_resource('wsg-websocket-gateway-social-api',
    port_forwards=['3001:3001'],
    labels=['app'],
    resource_deps=GATEWAY_DEPS,
)

# --- Frontend dev server (runs locally, not in K8s) ---
local_resource(
    'frontend-dev',
    serve_cmd='cd frontend && npm run dev',
    deps=['frontend/src', 'frontend/index.html'],
    labels=['app'],
    links=['http://localhost:5174'],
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
    env={'DDB_TABLE_PREFIX': 'gateway_'} if SHARED_MODE else {},
    resource_deps=[] if SHARED_MODE else ['wsg-websocket-gateway-dynamodb'],
    labels=['setup'],
)
