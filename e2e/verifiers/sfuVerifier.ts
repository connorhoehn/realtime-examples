// e2e/verifiers/sfuVerifier.ts
//
// Assertions on live LVS SFU state — used by e2e tests to confirm that
// publishers/viewers actually established RTC transports + producers +
// consumers + recordings on the SFU pod, not just that the front-end
// "looked OK".
//
// The SFU is a Node/Express service. Admin endpoints live under
// `/api/admin/*` and require `Authorization: Bearer <ADMIN_TOKEN>`. The
// default local-dev token is the literal string `admin` (see LVS
// src/auth/adminAuth.js); override via ADMIN_TOKEN env var.
//
// Cluster-wide state is aggregated by `/api/admin/diagnose/:arn` which
// fans out to every alive pod and merges WebRTC transports, pipe
// transports, producers, consumers, and ws-subscriber counts into a
// single response. We use that endpoint as the source of truth for
// per-channel state — single-pod local Tilt or multi-pod prod work the
// same way.

const DEFAULT_BASE_URL = process.env.LVS_BASE_URL ?? 'http://localhost:3901';
const DEFAULT_ADMIN_TOKEN = process.env.LVS_ADMIN_TOKEN ?? 'admin';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

export interface SfuVerifierOptions {
  baseUrl?: string;
  adminToken?: string;
}

export interface ChannelSummary {
  arn: string;
  name: string;
  recordingEnabled: boolean;
}

export interface ChannelState {
  arn: string;
  name?: string;
  recordingConfiguration?: { enabled?: boolean; destination?: string };
  [k: string]: unknown;
}

export interface ChannelProducer {
  id: string;
  kind: 'audio' | 'video';
  participantId?: string;
  dtlsState?: string;
}

export interface ChannelConsumer {
  id: string;
  producerId: string;
  kind: 'audio' | 'video';
  paused: boolean;
}

export interface ChannelLiveState {
  participantIds: string[];
  producers: ChannelProducer[];
  consumers: ChannelConsumer[];
  viewerCount: number;
  recordingActive: boolean;
}

export interface SfuStats {
  rooms: { rooms: number; participants: number; producers: number; consumers: number };
  transports: {
    webRtcTransports: number;
    /** Server-side transports in the same registry — recording DirectTransports,
     *  HLS / thumbnail / tap PlainTransports (LVS f11bbf3); absent on older builds. */
    serverTransports?: number;
    serverTransportsByType?: Record<string, number>;
    pipeTransports: number;
    producers: number;
    consumers: number;
  };
}

export interface ChannelMedia {
  arn: string;
  producers: Array<{ id: string; kind: string; participantId: string; paused?: boolean }>;
  transports: Array<{ id: string; direction: string; participantId: string | null; dtlsState: string }>;
  consumers: Array<{
    id: string;
    producerId: string;
    kind: string;
    transportId: string;
    subscriberId: string | null;
    paused: boolean;
    producerPaused: boolean;
    currentLayers: { spatialLayer?: number; temporalLayer?: number } | null;
    preferredLayers: { spatialLayer?: number; temporalLayer?: number } | null;
    byteCount: number | null;
  }>;
}

export interface RecordingHandle {
  recordingId: string;
  segDir: string;
}

/**
 * Verifier for LVS SFU state. Hits admin endpoints with the bearer
 * token; falls back to public channel endpoints where the admin
 * surface doesn't expose the data directly.
 */
export class SfuVerifier {
  private readonly baseUrl: string;
  private readonly adminToken: string;

  constructor(opts: SfuVerifierOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.adminToken = opts.adminToken ?? DEFAULT_ADMIN_TOKEN;
  }

  // ── Channels ────────────────────────────────────────────────────────

  async channels(): Promise<ChannelSummary[]> {
    const body = await this.fetchJson('/api/channels');
    const arr = Array.isArray(body) ? body : [];
    return arr.map((ch: Record<string, unknown>) => ({
      arn: String(ch.arn ?? ''),
      name: String(ch.name ?? ''),
      recordingEnabled: Boolean(
        (ch.recordingConfiguration as Record<string, unknown> | undefined)?.enabled,
      ),
    }));
  }

  /**
   * Resolve a lobby to its channel via LVS's authoritative
   * GET /api/sessions/by-lobby/:lobbyName. Channel NAMES equal the
   * lobby only for sessions created after 2026-08-21 (853e5dc) —
   * sessions that predate it (and any explicit-name session) carry a
   * UUID name, so `channels().find(c => c.name === lobby)` misses.
   * Returns null when the lobby has no active session.
   */
  async channelForLobby(lobbyName: string): Promise<ChannelSummary | null> {
    const res = await this.fetchRaw(`/api/sessions/by-lobby/${encodeURIComponent(lobbyName)}`);
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new Error(`channelForLobby(${lobbyName}) ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as Record<string, unknown>;
    const arn = String(body.channelArn ?? body.sessionId ?? '');
    if (!arn) return null;
    return { arn, name: lobbyName, recordingEnabled: false };
  }

  async getChannel(arn: string): Promise<ChannelState | null> {
    const enc = encodeURIComponent(arn);
    const res = await this.fetchRaw(`/api/channels/${enc}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`getChannel(${arn}) ${res.status}: ${await res.text()}`);
    return (await res.json()) as ChannelState;
  }

  // ── Per-channel live state ──────────────────────────────────────────

  async channelState(arn: string): Promise<ChannelLiveState> {
    const enc = encodeURIComponent(arn);
    const diag = await this.fetchJson(`/api/admin/diagnose/${enc}`);

    const producers: ChannelProducer[] = [];
    const consumers: ChannelConsumer[] = [];
    const participantIds = new Set<string>();
    let viewerCount = 0;

    const pods = Array.isArray(diag?.pods) ? diag.pods : [];
    for (const pod of pods) {
      const local = Array.isArray(pod.localProducers) ? pod.localProducers : [];
      const piped = Array.isArray(pod.pipedProducers) ? pod.pipedProducers : [];
      for (const p of [...local, ...piped]) {
        const id = String(p.producerId ?? p.id ?? '');
        if (!id) continue;
        producers.push({
          id,
          kind: (p.kind === 'audio' ? 'audio' : 'video') as 'audio' | 'video',
          participantId: p.participantId ? String(p.participantId) : undefined,
          dtlsState: p.dtlsState ? String(p.dtlsState) : undefined,
        });
        if (p.participantId) participantIds.add(String(p.participantId));
      }

      const wrt = Array.isArray(pod.webRtcTransports) ? pod.webRtcTransports : [];
      for (const t of wrt) {
        viewerCount += Number(t.consumerCount ?? 0) || 0;
      }
    }

    // Consumers aren't surfaced by /diagnose at the consumer-id level —
    // use the per-channel producers endpoint (which lists raw producers
    // including isPiped). For consumer detail we'd need a per-pod
    // `/api/diag` walk; for now the consumer slot is best-effort and
    // populated from viewerCount + producer mapping when available.
    // (Most e2e assertions key on producer existence + viewerCount.)

    const recordingActive = await this.isRecordingActive(arn);

    return {
      participantIds: Array.from(participantIds),
      producers,
      consumers,
      viewerCount,
      recordingActive,
    };
  }

  private async isRecordingActive(arn: string): Promise<boolean> {
    // Best signal: list recordings for this channel; if any row has
    // `status: 'active'` or no `endedAt`, recording is live.
    const enc = encodeURIComponent(arn);
    const res = await this.fetchRaw(`/api/channels/${enc}/recordings`);
    if (!res.ok) return false;
    const items = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(items) || items.length === 0) return false;
    return items.some(
      (r) => (r.status as string) === 'active' || !r.endedAt,
    );
  }

  // ── Node-wide media snapshot ────────────────────────────────────────

  /** GET /api/stats — room + live transport counts for this SFU node. */
  async stats(): Promise<SfuStats> {
    return (await this.fetchJson('/api/stats')) as SfuStats;
  }

  /**
   * One channel's media graph from GET /api/debug/state: who publishes
   * which tracks, and every subscriber transport's consumers (with the
   * producer each forwards — LVS 095b4d9). This is where "one consumer
   * per (member, other member's track)" and a duplicate subscription are
   * countable; /api/admin/diagnose only gives per-transport counts.
   */
  async channelMedia(arn: string): Promise<ChannelMedia> {
    const state = await this.fetchJson('/api/debug/state');
    const room = state?.rooms?.[arn] as
      | { participants: Array<{ id: string; producers: Array<{ id: string; kind: string; closed: boolean }> }> }
      | undefined;
    const producers: ChannelMedia['producers'] = [];
    for (const p of room?.participants ?? []) {
      for (const pr of p.producers ?? []) {
        if (!pr.closed) producers.push({ id: pr.id, kind: pr.kind, participantId: p.id });
      }
    }
    const pausedById = new Map<string, boolean>();
    for (const pr of (state?.producers?.list ?? []) as Array<{ id: string; paused: boolean }>) {
      pausedById.set(pr.id, Boolean(pr.paused));
    }
    for (const pr of producers) pr.paused = pausedById.get(pr.id) ?? false;
    const transports: ChannelMedia['transports'] = [];
    const consumers: ChannelMedia['consumers'] = [];
    for (const t of (state?.transports?.webrtc ?? []) as Array<Record<string, any>>) {
      if (t.roomId !== arn) continue;
      transports.push({ id: t.id, direction: t.direction, participantId: t.participantId ?? null, dtlsState: t.dtlsState });
      for (const c of (t.consumers ?? []) as Array<Record<string, any>>) {
        consumers.push({
          id: c.id,
          producerId: c.producerId,
          kind: c.kind,
          transportId: t.id,
          subscriberId: t.participantId ?? null,
          paused: Boolean(c.paused),
          producerPaused: Boolean(c.producerPaused),
          currentLayers: c.currentLayers ?? null,
          preferredLayers: c.preferredLayers ?? null,
          byteCount: c.stats?.byteCount ?? null,
        });
      }
    }
    return { arn, producers, transports, consumers };
  }

  // ── Wait helpers ────────────────────────────────────────────────────

  async waitForProducer(
    arn: string,
    participantId: string,
    kind: 'audio' | 'video',
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<void> {
    await this.poll(
      async () => {
        const state = await this.channelState(arn).catch(() => null);
        if (!state) return false;
        return state.producers.some(
          (p) => p.participantId === participantId && p.kind === kind,
        );
      },
      timeoutMs,
      `producer (participant=${participantId}, kind=${kind}) on channel ${arn}`,
    );
  }

  async waitForConsumer(
    arn: string,
    producerId: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<void> {
    // /diagnose only exposes per-transport consumerCount, not consumer
    // ids — wait until at least one consumer exists for the channel and
    // the producer is still alive. This is the strongest signal
    // available without adding a per-pod consumer-by-producer endpoint.
    await this.poll(
      async () => {
        const state = await this.channelState(arn).catch(() => null);
        if (!state) return false;
        const producerLive = state.producers.some((p) => p.id === producerId);
        return producerLive && state.viewerCount > 0;
      },
      timeoutMs,
      `consumer for producer ${producerId} on channel ${arn}`,
    );
  }

  async waitForRecording(
    arn: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<RecordingHandle> {
    const enc = encodeURIComponent(arn);
    let last: RecordingHandle | null = null;
    await this.poll(
      async () => {
        const res = await this.fetchRaw(`/api/channels/${enc}/recordings`);
        if (!res.ok) return false;
        const items = (await res.json()) as Array<Record<string, unknown>>;
        if (!Array.isArray(items) || items.length === 0) return false;
        const active = items.find((r) => !r.endedAt) ?? items[0];
        if (!active) return false;
        last = {
          recordingId: String(active.recordingId ?? ''),
          segDir: String(active.segDir ?? active.path ?? ''),
        };
        return Boolean(last.recordingId);
      },
      timeoutMs,
      `recording on channel ${arn}`,
    );
    if (!last) throw new Error(`waitForRecording: race — last was null after poll`);
    return last;
  }

  // ── Internal HTTP helpers ───────────────────────────────────────────

  private async fetchRaw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.adminToken}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    return fetch(`${this.baseUrl}${path}`, { ...init, headers });
  }

  private async fetchJson(path: string): Promise<any> {
    const res = await this.fetchRaw(path);
    if (!res.ok) {
      throw new Error(`GET ${path} ${res.status}: ${await res.text().catch(() => '')}`);
    }
    return res.json();
  }

  private async poll(
    cond: () => Promise<boolean>,
    timeoutMs: number,
    label: string,
  ): Promise<void> {
    const start = Date.now();
    let attempts = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      attempts++;
      try {
        if (await cond()) return;
      } catch {
        /* swallow + retry */
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `SfuVerifier: timed out after ${timeoutMs}ms (${attempts} attempts) waiting for ${label}`,
        );
      }
      await sleep(DEFAULT_POLL_INTERVAL_MS);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
