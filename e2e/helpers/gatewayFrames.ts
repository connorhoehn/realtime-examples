// e2e/helpers/gatewayFrames.ts
//
// Records the gateway WebSocket's frames (the :18080 socket only — Vite's
// HMR socket is dropped) through a CDP session, per the cdp-ws-events
// idiom: the frames are the proof an action did something. Frames are
// keyed `<type|service>.<action|event>` so a call frame reads `call.invite`.

import type { BrowserContext, CDPSession, Page } from '@playwright/test';

export interface GatewayFrame {
  dir: 'sent' | 'recv';
  /** `<type|service>.<action|event>` — e.g. `call.accepted`. */
  key: string;
  t: number;
  frame: Record<string, unknown>;
}

export interface GatewaySocketEvent {
  t: number;
  kind: 'created' | 'closed' | 'error';
  url?: string;
  message?: string;
}

const GATEWAY_PORT = process.env.GATEWAY_PORT ?? '18080';

export class GatewayFrameRecorder {
  readonly frames: GatewayFrame[] = [];
  readonly socketEvents: GatewaySocketEvent[] = [];
  private readonly sockets = new Map<string, string>();

  private constructor(private readonly cdp: CDPSession) {}

  static async attach(context: BrowserContext, page: Page): Promise<GatewayFrameRecorder> {
    const cdp = await context.newCDPSession(page);
    const rec = new GatewayFrameRecorder(cdp);
    await cdp.send('Network.enable');
    cdp.on('Network.webSocketCreated', (e) => {
      rec.sockets.set(e.requestId, e.url);
      if (rec.isGateway(e.requestId)) rec.socketEvents.push({ t: Date.now(), kind: 'created', url: e.url });
    });
    cdp.on('Network.webSocketClosed', (e) => {
      if (rec.isGateway(e.requestId)) rec.socketEvents.push({ t: Date.now(), kind: 'closed' });
    });
    cdp.on('Network.webSocketFrameError', (e) => {
      if (rec.isGateway(e.requestId)) rec.socketEvents.push({ t: Date.now(), kind: 'error', message: e.errorMessage });
    });
    cdp.on('Network.webSocketFrameSent', (e) => rec.record(e.requestId, 'sent', e.response.payloadData));
    cdp.on('Network.webSocketFrameReceived', (e) => rec.record(e.requestId, 'recv', e.response.payloadData));
    return rec;
  }

  private isGateway(requestId: string): boolean {
    const url = this.sockets.get(requestId);
    // A socket created before attach() has no url on record — keep it
    // unless it is visibly the Vite HMR socket.
    if (!url) return true;
    return url.includes(`:${GATEWAY_PORT}`);
  }

  private record(requestId: string, dir: 'sent' | 'recv', raw: string): void {
    if (!this.isGateway(requestId)) return;
    let f: Record<string, unknown>;
    try {
      f = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!f || typeof f !== 'object') return;
    const ns = String(f.type ?? f.service ?? '?');
    const act = String(f.action ?? f.event ?? '?');
    this.frames.push({ dir, key: `${ns}.${act}`, t: Date.now(), frame: f });
  }

  /** Frames whose key matches, optionally only those at or after `since`. */
  select(key: string | RegExp, since = 0): GatewayFrame[] {
    return this.frames.filter(
      (f) => f.t >= since && (typeof key === 'string' ? f.key === key : key.test(f.key)),
    );
  }

  /** Resolves with the first frame (at or after `since`) that matches. */
  async waitFor(
    key: string | RegExp,
    opts: { since?: number; timeoutMs?: number; where?: (f: GatewayFrame) => boolean } = {},
  ): Promise<GatewayFrame> {
    const { since = 0, timeoutMs = 10_000, where } = opts;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.select(key, since).find((f) => !where || where(f));
      if (hit) return hit;
      if (Date.now() > deadline) {
        throw new Error(`GatewayFrameRecorder.waitFor(${String(key)}): no frame in ${timeoutMs}ms`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** A JSON-able log: every frame plus the socket lifecycle. */
  toJSON(): { frames: GatewayFrame[]; socketEvents: GatewaySocketEvent[] } {
    return { frames: this.frames, socketEvents: this.socketEvents };
  }

  async detach(): Promise<void> {
    await this.cdp.detach().catch(() => {});
  }
}
