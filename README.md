# realtime-examples

A WebSocket gateway and a React client that show a realtime stack working together:
chat, presence, shared documents, pipelines and calls. The gateway holds the socket
sessions, fans events out through Redis and keeps durable state in DynamoDB.

Use it as a starting point for an app that needs those features, or run it as the
gateway behind your own frontend. It is not a library: the client hooks and server
modules it uses live in `realtime-modules`.

## Paste this into Claude or Codex

```text
Set up the realtime gateway from https://github.com/connorhoehn/realtime-examples on
this machine.

1. Check that Docker with Compose v2 and Node 20 or newer are installed, and that
   ports 8080, 6379 and 8000 are free. Tell me what is missing before you install
   anything.
2. git clone https://github.com/connorhoehn/realtime-examples.git. Everything it
   builds from is public: no GitHub account, SSH key or token is needed.
3. In examples/adopter-quickstart run
   "docker compose -f docker-compose.adopter.yml up -d --build". It starts the
   gateway, Redis and DynamoDB Local. The first build takes several minutes.
4. Verify: http://localhost:8080/health returns "status": "healthy".
5. Prove a message arrives: from the repository root run "npm ci", then a short Node
   script using the "ws" package that opens two sockets to ws://localhost:8080, has
   both send {"service":"chat","action":"join","channel":"general"} and wait for the
   "joined" reply, sends {"service":"chat","action":"send","channel":"general",
   "message":"hello"} from the first, and prints what the second receives.

Report the health result, the message the second socket received, and how to stop the
stack. Login is off in this setup, so keep it on this machine. Don't deploy anything
or create cloud resources.
```

## By hand

```bash
git clone https://github.com/connorhoehn/realtime-examples.git
cd realtime-examples/examples/adopter-quickstart
docker compose -f docker-compose.adopter.yml up -d --build
curl http://localhost:8080/health
docker compose -f docker-compose.adopter.yml down    # stop it
```

For the React client with documents, pipelines and calls, follow
[docs/QUICKSTART.md](docs/QUICKSTART.md); it clones and builds the sibling services.
Commands for working on the code are in [docs/development.md](docs/development.md).

## Example

Connect a React app to the running gateway, after
`npm install github:connorhoehn/realtime-modules`:

```tsx
import { GatewaySocketProvider, useChat } from '@connorhoehn/realtime-modules/client';

const URL = import.meta.env.VITE_WS_URL;       // ws://localhost:8080

function ChatBox() {
  const { messages, sendMessage } = useChat('general');
  return (
    <>
      {messages.map((m) => <div key={m.id}>{m.message}</div>)}
      <button onClick={() => sendMessage('hello from my new app')}>Send</button>
    </>
  );
}

export default function App() {
  return (
    <GatewaySocketProvider url={URL} channel="general" features={['chat']}>
      <ChatBox />
    </GatewaySocketProvider>
  );
}
```

Messages sent here reach every client on the `general` channel. To add slash commands
see [docs/chat-command-plugins.md](docs/chat-command-plugins.md), and to build a whole
app see [docs/guides/build-an-app.md](docs/guides/build-an-app.md).

It works with `realtime-modules`, `ui-components`, `platform-api` and
`live-video-streaming`.
