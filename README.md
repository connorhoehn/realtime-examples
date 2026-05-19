# WebSocket Gateway

![WebSocket Gateway Demo](./assets/websocket_gateway_demo.gif)

The first application built on a personal real-time toolkit. The gateway terminates WebSocket sessions, fans out signal events via Redis, and exercises shared libraries (`distributed-core`, `service-runtime`, `event-catalog`, `pipeline-runtime`, and the upcoming `realtime-modules`) end-to-end.

See [Toolkit + Apps](#toolkit--apps) below and [`.planning/ROADMAP.md`](.planning/ROADMAP.md) (v7.0) for the locked strategic shape.

## Features
- **WebSocket Server**: Real-time bidirectional communication
- **Redis Pub/Sub**: Message broadcasting across multiple server instances
- **AWS CDK**: Infrastructure as Code for AWS deployment
- **Docker**: Containerized application for easy deployment

## Architecture

Three deployables consume a shared set of in-process libraries. The gateway terminates WebSocket sessions; the platform-api owns control-plane REST + writes; message-queue is the durable bus. Ephemeral fan-out (presence, cursor, reaction, chat ticks) flows over Redis pub/sub; durable activity / pipeline / ingest / social writes flow through message-queue.

```mermaid
flowchart LR
  classDef deploy fill:#f0f8ff,stroke:#268bd2,stroke-width:2px
  classDef lib fill:#fff8e1,stroke:#b58900,stroke-dasharray: 4 2
  classDef bus fill:#fce5cd,stroke:#cc0000
  classDef client fill:#e8f5e9,stroke:#43a047
  classDef external fill:#f5f5f5,stroke:#888,stroke-dasharray: 6 3

  FE[Frontend<br/>Browser / WebSocket]
  class FE client

  subgraph Deployables
    GW[websocket-gateway<br/>signal-plane edge]
    PAPI[platform-api<br/>control plane / REST]
    MQ[message-queue<br/>durable bus]
  end
  class GW,PAPI,MQ deploy

  subgraph Libraries[Shared libraries in-process]
    DC[distributed-core<br/>HLC / Raft / registries]
    SR[service-runtime<br/>auth + observability + webhook-sig]
    EC[event-catalog<br/>schema registry library-only]
    PR[pipeline-runtime<br/>bridge + worker router]
    RM[realtime-modules<br/>CRDT / presence / cursor / reactions]
  end
  class DC,SR,EC,PR,RM lib

  subgraph Infra[Backing services]
    Redis[Redis pub/sub<br/>ephemeral signals]
    DDB[DynamoDB<br/>durable state]
  end
  class Redis bus
  class DDB bus

  FE -->|wss| GW
  FE -->|REST| PAPI

  GW <-->|HTTP + webhooks| PAPI
  PAPI -->|enqueue durable| MQ
  GW -->|enqueue durable| MQ
  MQ -->|deliver| PAPI

  GW --- DC
  GW --- SR
  GW --- EC
  GW --- RM
  PAPI --- DC
  PAPI --- SR
  PAPI --- EC
  PAPI --- PR
  PAPI --- RM

  GW --- Redis
  PAPI --- DDB
  MQ --- DDB

  LVS[live-video-streaming<br/>separate AWS-resident product]
  class LVS external
  PAPI -. video session mint .-> LVS
```

![Cursor Demo](./assets/cursor_multimode.gif)

The gateway hosts logical realtime services (chat, presence, cursor, reaction, CRDT) that the in-flight `realtime-modules` extraction is lifting into a reusable library. See `.planning/ROADMAP.md` (v7.0) for the extraction waves.

## Toolkit + Apps

The platform is a small set of **deployables** that consume a larger set of **libraries**. The gateway is the first app; `aws-agentcore` / OrgIQ is the likely second.

**Deployables (3):**
- `websocket-gateway` — this repo; signal-plane edge
- `platform-api` — control plane / REST
- `message-queue` — durable bus

**Libraries (5):**
- `distributed-core` — primitives (HLC, Raft, eviction timers, presence registry, ...)
- `service-runtime` — auth + observability + webhook signing
- `event-catalog` — schema registry (library-only; the `:3010` server is retired)
- `pipeline-runtime` — bridge types + worker router + wire bridge
- `realtime-modules` *(in scaffold)* — CRDT, presence, cursor, reactions lifted out of the gateway

**Separate product:**
- `live-video-streaming` — AWS-resident; not part of the toolkit roadmap

The v6.0 "M3 deployable split" of the gateway is **killed, not deferred**. v7.0 is the realtime-modules toolkit extraction in three waves; see `.planning/ROADMAP.md` and `.agent/CONSTITUTION.md`.

## Development

### Local Dev (no AWS required)

Runs the gateway + Redis in Docker with fake Cognito credentials. Auth rejects all tokens — useful for observing logs and server behaviour without connecting clients.

```bash
make dev-local        # start gateway + Redis
make dev-local-stop   # stop
```

**URLs:**
| Endpoint | URL |
|----------|-----|
| Health | http://localhost:8080/health |
| Cluster info | http://localhost:8080/cluster |
| Stats | http://localhost:8080/stats |

---

### AWS Testing (real Cognito auth)

Runs the gateway locally against your real AWS Cognito user pool. Generates a test user automatically — no credentials to manage.

**First time setup:**
```bash
make gen-env    # discovers Cognito pool, creates test user, writes .env.real
```

**Every run:**
```bash
make dev-real   # starts Redis (Docker), starts gateway, fetches JWT, prints wscat command
```

Output includes a ready-to-use connect command:
```
wscat -c "ws://localhost:8080?token=<JWT>"
```

**Send a message once connected:**
```bash
{"service":"chat","action":"send","channel":"public:test","data":{"text":"hello"}}
```

**URLs:**
| Endpoint | URL |
|----------|-----|
| Health | http://localhost:8080/health |
| Cluster info | http://localhost:8080/cluster |
| Stats | http://localhost:8080/stats |
| WebSocket | ws://localhost:8080?token=\<JWT\> |

**Re-run `make gen-env` any time to:**
- Rotate test credentials
- Pick up new infrastructure after `cdk deploy`

---

### Deployment
```bash
cdk deploy --all     # Deploy infrastructure
```

## Configuration

### Required Environment Variables
- `COGNITO_REGION`: AWS region for Cognito
- `COGNITO_USER_POOL_ID`: Cognito user pool ID
- `REDIS_ENDPOINT`: Redis hostname (default: localhost)
- `PORT`: WebSocket server port (default: 8080)

### Optional Features

#### IVS Chat (Persistent Chat with Moderation)

By default, the gateway uses ephemeral in-memory chat with 100 messages per channel stored in an LRU cache. For persistent chat history and content moderation, enable AWS IVS Chat integration.

**To enable:**
1. Deploy IVS Chat stack: `cdk deploy IvsChatStack`
2. Set environment variable: `IVS_CHAT_ROOM_ARN=<room-arn-from-cdk-output>`
3. Redeploy gateway: `cdk deploy WebSocketGatewayStack --force`

**What it provides:**
- Persistent chat history (stored in AWS IVS backend)
- Lambda-based content moderation (profanity filtering)
- Message delivery guarantees
- Cost: ~$1.62 per 1M messages (vs $0 for in-memory)

**Migration:** To preserve existing in-memory chat history when enabling IVS Chat, see `scripts/migrate-chat-to-ivs.js`

**Full deployment guide:** [.planning/phases/05-enhanced-reliability-optional/IVS-DEPLOYMENT.md](.planning/phases/05-enhanced-reliability-optional/IVS-DEPLOYMENT.md)

## WebSocket API
```javascript
// Simple message
ws.send("Hello, World!");

// Pub/Sub message
ws.send(JSON.stringify({
  channel: "chat-channel",
  message: "Hello!",
  timestamp: new Date().toISOString()
}));
```

## File Structure
```
├── bin/          # CDK app entry point
├── lib/          # CDK infrastructure code
├── src/          # Application code
│   ├── server.js # WebSocket server
│   ├── core/     # Core services
│   └── services/ # Chat, presence, cursor, reaction
├── test/clients/ # WebSocket test clients
└── Makefile      # Automation commands
```
