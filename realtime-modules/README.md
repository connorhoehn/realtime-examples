# @connorhoehn/realtime-modules

Realtime feature toolkit — packages reusable realtime experiences (chat,
presence, document-sharing, cursors, reactions, …) as **feature triples**:

1. **UI** — React components / hooks the consumer mounts into its app.
2. **Backend** — Express route mounters + worker wiring the consumer
   composes into its server.
3. **Manifest** — a [`FeatureManifest`](./src/feature-manifest/types.ts)
   declaring env vars, WS channel patterns, event-catalog declarations,
   feature dependencies, and install hooks.

The triple model lets a host application install a feature with a single
import on the frontend and a single mounter call on the backend, while
the manifest tells the platform (gateway, edge-gateway, realtime-fanout)
which channels and events to expect.

## Status

**Skeleton stage.** No features extracted yet — this package currently
ships only the `FeatureManifest` contract that all future feature
subpaths will conform to. Features will be added as subpath exports,
e.g.:

```ts
import { ChatManifest } from '@connorhoehn/realtime-modules/chat';
import { mountChatRoutes } from '@connorhoehn/realtime-modules/chat/server';
import { ChatPanel } from '@connorhoehn/realtime-modules/chat/client';
```

## Installing a feature (target shape)

```ts
// Backend
import express from 'express';
import { mountChatRoutes } from '@connorhoehn/realtime-modules/chat/server';

const app = express();
mountChatRoutes(app, { /* config */ });
```

```tsx
// Frontend
import { ChatPanel } from '@connorhoehn/realtime-modules/chat/client';

export function App() {
  return <ChatPanel channelId="room-42" />;
}
```

The platform reads `ChatManifest` to know which WS channels the feature
subscribes/publishes on and which events it emits to the event-catalog.

## Reference consumer

[`websocket-gateway`](https://github.com/connorhoehn/websocket-gateway)
is the reference consumer and (for now) the host repository of this
package. Later extraction to a standalone repo is a separate decision.

## Peer dependencies

Peer-deps are **optional** so that subpaths can be cherry-picked without
pulling unrelated runtimes:

- `react` — required only for `…/client` subpaths.
- `express` — required only for `…/server` subpaths that mount HTTP routes.
- `yjs` — required only for CRDT-backed features (e.g. document-sharing).

## License

MIT
