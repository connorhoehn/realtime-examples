// e2e/clients/restClient.ts
//
// Typed REST client for the e2e suite. Drives the platform-api + gateway
// HTTP surfaces directly (no browser) so scenario tests can:
//   - seed rooms / users / recordings without Playwright round-trips
//   - validate REST behaviour in parallel with the Playwright suite
//   - inspect server-side state after a WS interaction
//
// Auth model: tests pick a user via .withUser('hank'), which mints a dev
// JWT via fixtures/identity.ts and attaches it as `Authorization: Bearer …`
// to every request. This matches the SKIP_AUTH bypass the local-dev stack
// uses (gateway + platform-api both decode the sub without signature
// verification when SKIP_AUTH=true).
//
// Error model: every non-2xx response throws RestClientError. The error
// carries the HTTP status, the parsed code (if the response body looked
// like `{ code, error }`), and the raw response body so test assertions
// can match on any of them.
//
// Drain tolerance: the gateway returns 503 + Retry-After during graceful
// drain (cluster scale-down). We auto-retry 503s up to 3× with a short
// linear backoff so a flaky drain window doesn't fail a test run.

import { mintDevJwt, type DevIdentity } from '../fixtures/identity';

// ---------------------------------------------------------------------------
// Shapes — kept local so the e2e suite has no hard dep on platform-api or
// realtime-modules. If the real types diverge, the e2e suite still
// type-checks; tests using new fields just need to extend here.
// ---------------------------------------------------------------------------

export interface Room {
  /** URL-safe identifier — what tests use to address the room. */
  slug: string;
  /** Human-readable name. */
  name: string;
  /** active | archived — anything else is treated as 'unknown' by the FE. */
  state?: 'active' | 'archived' | string;
  /** Permissions / per-feature toggles. */
  settings?: {
    audioOnly?: boolean;
    recordingEnabled?: boolean;
    [key: string]: unknown;
  };
  createdAt?: string;
  ownerUserId?: string;
  [key: string]: unknown;
}

export interface CreateRoomInput {
  /** Required — human-readable; platform-api slugifies it server-side. */
  name: string;
  /** Optional preferred slug; server may rewrite to dedupe. */
  slug?: string;
  /** Free-form settings — see Room.settings. */
  settings?: Room['settings'];
  /** Initial member list (excluding the creator, who is implicit owner). */
  memberUserIds?: string[];
}

export interface JoinRoomResult {
  sessionId: string;
  /** The joined room (post-membership-update). */
  room: Room;
}

export interface RoomMember {
  userId: string;
  role: 'owner' | 'admin' | 'member' | string;
  joinedAt?: string;
  displayName?: string;
}

export interface PresenceUser {
  clientId: string;
  userId?: string;
  status?: 'online' | 'offline' | 'typing' | string;
  metadata?: Record<string, unknown>;
  lastSeen?: string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class RestClientError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;
  readonly url: string;
  readonly method: string;

  constructor(
    message: string,
    init: {
      status: number;
      code?: string | null;
      body?: unknown;
      url: string;
      method: string;
    }
  ) {
    super(message);
    this.name = 'RestClientError';
    this.status = init.status;
    this.code = init.code ?? null;
    this.body = init.body;
    this.url = init.url;
    this.method = init.method;
  }
}

// ---------------------------------------------------------------------------
// Client surface
// ---------------------------------------------------------------------------

export interface RestClientBaseUrls {
  /** platform-api base, e.g. http://localhost:13001 */
  platformApi: string;
  /** gateway base, e.g. http://localhost:18080 */
  gateway: string;
  /** live-video-streaming base, e.g. http://localhost:3901 */
  lvs: string;
}

export interface RestClientOptions {
  baseUrls?: Partial<RestClientBaseUrls>;
  /** Override the default fetch (useful for instrumenting in tests). */
  fetchImpl?: typeof fetch;
  /** Max retries on 503 (default 3). */
  maxRetries?: number;
  /** Base linear backoff between retries (default 200ms). */
  retryBackoffMs?: number;
  /** Per-request timeout in ms (default 15_000). */
  requestTimeoutMs?: number;
}

const DEFAULT_BASE_URLS: RestClientBaseUrls = {
  platformApi: process.env.PLATFORM_API_URL ?? 'http://localhost:13001',
  gateway: process.env.GATEWAY_HTTP_URL ?? 'http://localhost:18080',
  lvs: process.env.LVS_URL ?? 'http://localhost:3901',
};

// Sugar sub-clients are typed as interfaces so they're easy to mock in tests.

export interface RoomMemberSubClient {
  list(): Promise<RoomMember[]>;
  add(uid: string, role?: string): Promise<void>;
  remove(uid: string): Promise<void>;
}

export interface RoomsSubClient {
  list(opts?: { state?: 'active' | 'archived'; q?: string }): Promise<Room[]>;
  get(slug: string): Promise<Room>;
  create(input: CreateRoomInput): Promise<Room>;
  update(slug: string, patch: Partial<Room>): Promise<Room>;
  archive(slug: string): Promise<void>;
  join(slug: string): Promise<JoinRoomResult>;
  leave(slug: string, sessionId: string): Promise<void>;
  members(slug: string): RoomMemberSubClient;
}

export interface VideoSessionsSubClient {
  findOrCreate(input: {
    lobbyName: string;
    recordingConfiguration?: unknown;
  }): Promise<{ sessionId: string; reused: boolean }>;
  join(
    sessionId: string,
    displayName?: string
  ): Promise<{ token: string; participantId: string; userId: string }>;
  end(sessionId: string, participantId: string): Promise<void>;
}

export interface RecordingsSubClient {
  list(opts?: {
    limit?: number;
    cursor?: string;
    lobbyName?: string;
  }): Promise<{ items: unknown[]; cursor: string | null }>;
  get(recordingId: string): Promise<unknown>;
  playbackToken(
    recordingId: string
  ): Promise<{ playlistUrl: string; token: string | null }>;
}

export interface PresenceSubClient {
  channelSnapshot(
    channel: string
  ): Promise<{ channel: string; presence: PresenceUser[] }>;
}

export interface AdminRoomsSubClient {
  list(): Promise<unknown[]>;
  get(slug: string): Promise<unknown>;
}

export interface AdminHealthSubClient {
  recordings(): Promise<unknown>;
  sessions(): Promise<unknown>;
}

export interface AdminQuotasSubClient {
  reset(account: string): Promise<{ resetCount: number }>;
}

export interface AdminSubClient {
  rooms: AdminRoomsSubClient;
  health: AdminHealthSubClient;
  quotas: AdminQuotasSubClient;
}

export interface RestClient {
  /** Returns a new client bound to the given dev user — original is unchanged. */
  /** opts.isolated:false forces the legacy SHARED dev subject (dev-<name>)
   *  regardless of the run-identity policy — for asserting what a REAL
   *  dev user can(not) see. */
  withUser(userName: string, opts?: { isolated?: boolean }): RestClient;
  /** The active dev identity (or null if unauthenticated). */
  readonly currentUser: DevIdentity | null;
  readonly baseUrls: RestClientBaseUrls;

  rooms: RoomsSubClient;
  videoSessions: VideoSessionsSubClient;
  recordings: RecordingsSubClient;
  presence: PresenceSubClient;
  admin: AdminSubClient;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

class RestClientImpl implements RestClient {
  readonly baseUrls: RestClientBaseUrls;
  readonly currentUser: DevIdentity | null;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly retryBackoffMs: number;
  private readonly requestTimeoutMs: number;

  constructor(
    opts: RestClientOptions = {},
    currentUser: DevIdentity | null = null
  ) {
    this.baseUrls = { ...DEFAULT_BASE_URLS, ...(opts.baseUrls ?? {}) };
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryBackoffMs = opts.retryBackoffMs ?? 200;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.currentUser = currentUser;
  }

  withUser(userName: string, opts?: { isolated?: boolean }): RestClient {
    const identity = mintDevJwt(userName, opts);
    return new RestClientImpl(
      {
        baseUrls: this.baseUrls,
        fetchImpl: this.fetchImpl,
        maxRetries: this.maxRetries,
        retryBackoffMs: this.retryBackoffMs,
        requestTimeoutMs: this.requestTimeoutMs,
      },
      identity
    );
  }

  // ── Low-level request --------------------------------------------------

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(extra ?? {}),
    };
    if (this.currentUser) {
      headers['Authorization'] = `Bearer ${this.currentUser.idToken}`;
    }
    return headers;
  }

  private async request<T>(opts: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    url: string;
    body?: unknown;
    expectEmpty?: boolean;
  }): Promise<T> {
    const { method, url, body, expectEmpty } = opts;
    const headers = this.buildHeaders(
      body !== undefined ? { 'Content-Type': 'application/json' } : undefined
    );

    let lastError: RestClientError | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        this.requestTimeoutMs
      );
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        // Network-level error — surface immediately with status=0.
        throw new RestClientError(
          `${method} ${url} failed: ${(err as Error).message}`,
          { status: 0, body: null, url, method }
        );
      }
      clearTimeout(timer);

      if (res.status === 503 && attempt < this.maxRetries) {
        // Drain — wait + retry.
        await new Promise((resolve) =>
          setTimeout(resolve, this.retryBackoffMs * (attempt + 1))
        );
        continue;
      }

      const text = await res.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      if (!res.ok) {
        const codeFromBody =
          parsed &&
          typeof parsed === 'object' &&
          'code' in (parsed as Record<string, unknown>)
            ? String((parsed as Record<string, unknown>).code)
            : null;
        const messageFromBody =
          parsed &&
          typeof parsed === 'object' &&
          'error' in (parsed as Record<string, unknown>)
            ? String((parsed as Record<string, unknown>).error)
            : res.statusText;
        lastError = new RestClientError(
          `${method} ${url} → ${res.status}: ${messageFromBody}`,
          {
            status: res.status,
            code: codeFromBody,
            body: parsed,
            url,
            method,
          }
        );
        throw lastError;
      }

      if (expectEmpty) {
        return undefined as unknown as T;
      }

      return (parsed ?? ({} as T)) as T;
    }

    // Loop exhausted without throwing or returning — happens only when every
    // attempt returned 503 AND attempt < maxRetries was false on the last
    // pass; surface the last error if we have one, else a synthetic.
    if (lastError) throw lastError;
    throw new RestClientError(
      `${method} ${url} → exhausted ${this.maxRetries + 1} attempts (503 loop)`,
      { status: 503, body: null, url, method }
    );
  }

  private get(url: string): Promise<unknown> {
    return this.request({ method: 'GET', url });
  }
  private post<T = unknown>(url: string, body?: unknown): Promise<T> {
    return this.request<T>({ method: 'POST', url, body });
  }
  private patch<T = unknown>(url: string, body?: unknown): Promise<T> {
    return this.request<T>({ method: 'PATCH', url, body });
  }
  private del(url: string): Promise<void> {
    return this.request<void>({ method: 'DELETE', url, expectEmpty: true });
  }

  // ── Rooms (platform-api) ----------------------------------------------

  rooms: RoomsSubClient = {
    list: async (opts) => {
      const params = new URLSearchParams();
      if (opts?.state) params.set('state', opts.state);
      if (opts?.q) params.set('q', opts.q);
      const qs = params.toString();
      const url = `${this.baseUrls.platformApi}/api/rooms${qs ? `?${qs}` : ''}`;
      const res = (await this.get(url)) as { rooms?: Room[] } | Room[];
      // platform-api shape: { rooms: [...] }. Tolerate raw arrays too.
      return Array.isArray(res) ? res : (res.rooms ?? []);
    },
    get: async (slug) => {
      const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}`;
      return (await this.get(url)) as Room;
    },
    create: async (input) => {
      const url = `${this.baseUrls.platformApi}/api/rooms`;
      // platform-api returns `{ room: Room }`; tolerate a raw Room body
      // too in case the contract ever flattens.
      const res = await this.post<Room | { room: Room }>(url, input);
      return (res as { room?: Room })?.room ?? (res as Room);
    },
    update: async (slug, patch) => {
      const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}`;
      const res = await this.patch<Room | { room: Room }>(url, patch);
      return (res as { room?: Room })?.room ?? (res as Room);
    },
    archive: async (slug) => {
      // platform-api exposes archive as `POST /:slug/archive` (soft-delete,
      // see hangoutRooms.ts:469). DELETE /:slug is not wired — using it
      // returns 404 because the only DELETE route is /:slug/members/:userId.
      const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/archive`;
      await this.post(url, {});
    },
    join: async (slug) => {
      const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/join`;
      return await this.post<JoinRoomResult>(url, {});
    },
    leave: async (slug, sessionId) => {
      const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/leave`;
      await this.post(url, { sessionId });
    },
    members: (slug) => ({
      list: async () => {
        const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/members`;
        const res = (await this.get(url)) as
          | { members?: RoomMember[] }
          | RoomMember[];
        return Array.isArray(res) ? res : (res.members ?? []);
      },
      add: async (uid, role) => {
        const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/members`;
        await this.post(url, { userId: uid, role: role ?? 'member' });
      },
      remove: async (uid) => {
        const url = `${this.baseUrls.platformApi}/api/rooms/${encodeURIComponent(slug)}/members/${encodeURIComponent(uid)}`;
        await this.del(url);
      },
    }),
  };

  // ── Video sessions (platform-api) -------------------------------------

  videoSessions: VideoSessionsSubClient = {
    findOrCreate: async (input) => {
      const url = `${this.baseUrls.platformApi}/api/video/sessions`;
      return await this.post<{ sessionId: string; reused: boolean }>(url, {
        lobbyName: input.lobbyName,
        findOrCreate: true,
        ...(input.recordingConfiguration
          ? { recordingConfiguration: input.recordingConfiguration }
          : {}),
      });
    },
    join: async (sessionId, displayName) => {
      const url = `${this.baseUrls.platformApi}/api/video/sessions/${encodeURIComponent(sessionId)}/join`;
      const body: Record<string, unknown> = {};
      if (displayName) body.displayName = displayName;
      return await this.post<{
        token: string;
        participantId: string;
        userId: string;
      }>(url, body);
    },
    end: async (sessionId, participantId) => {
      const url = `${this.baseUrls.platformApi}/api/video/sessions/${encodeURIComponent(sessionId)}/end`;
      await this.post(url, { participantId });
    },
  };

  // ── Recordings (platform-api) -----------------------------------------

  recordings: RecordingsSubClient = {
    list: async (opts) => {
      const params = new URLSearchParams();
      if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
      if (opts?.cursor) params.set('cursor', opts.cursor);
      if (opts?.lobbyName) params.set('lobbyName', opts.lobbyName);
      const qs = params.toString();
      const url = `${this.baseUrls.platformApi}/api/recordings${qs ? `?${qs}` : ''}`;
      const res = (await this.get(url)) as {
        items?: unknown[];
        cursor?: string | null;
      };
      return {
        items: res.items ?? [],
        cursor: res.cursor ?? null,
      };
    },
    get: async (recordingId) => {
      const url = `${this.baseUrls.platformApi}/api/recordings/${encodeURIComponent(recordingId)}`;
      return await this.get(url);
    },
    playbackToken: async (recordingId) => {
      const url = `${this.baseUrls.platformApi}/api/recordings/${encodeURIComponent(recordingId)}/playback-token`;
      const res = (await this.post(url, {})) as {
        playlistUrl?: string;
        token?: string | null;
      };
      return {
        playlistUrl: res.playlistUrl ?? '',
        token: res.token ?? null,
      };
    },
  };

  // ── Presence (gateway) ------------------------------------------------

  presence: PresenceSubClient = {
    channelSnapshot: async (channel) => {
      const url = `${this.baseUrls.gateway}/api/presence/channel/${encodeURIComponent(channel)}`;
      const res = (await this.get(url)) as
        | { channel?: string; presence?: PresenceUser[]; users?: PresenceUser[] };
      // Gateway returns `users` in some routes and `presence` in others —
      // normalise so tests don't have to branch. Also lift `userId` out
      // of metadata.userId when the top-level field is absent — that's
      // the shape the snapshot endpoint actually returns (clientId is
      // always top-level; userId rides inside metadata next to displayName).
      const raw = res.presence ?? res.users ?? [];
      const presence: PresenceUser[] = raw.map((p) => {
        if (p.userId) return p;
        const md = (p.metadata ?? {}) as Record<string, unknown>;
        const liftedUserId =
          typeof md.userId === 'string' ? md.userId : undefined;
        return liftedUserId ? { ...p, userId: liftedUserId } : p;
      });
      return {
        channel: res.channel ?? channel,
        presence,
      };
    },
  };

  // ── Admin (gateway) ---------------------------------------------------

  admin: AdminSubClient = {
    rooms: {
      list: async () => {
        const url = `${this.baseUrls.gateway}/api/admin/rooms`;
        const res = (await this.get(url)) as
          | { rooms?: unknown[] }
          | unknown[];
        return Array.isArray(res) ? res : (res.rooms ?? []);
      },
      get: async (slug) => {
        const url = `${this.baseUrls.gateway}/api/admin/rooms/${encodeURIComponent(slug)}`;
        return await this.get(url);
      },
    },
    health: {
      recordings: async () => {
        const url = `${this.baseUrls.gateway}/api/admin/health/recordings`;
        return await this.get(url);
      },
      sessions: async () => {
        const url = `${this.baseUrls.gateway}/api/admin/health/sessions`;
        return await this.get(url);
      },
    },
    quotas: {
      reset: async (account) => {
        const url = `${this.baseUrls.gateway}/api/admin/quotas/${encodeURIComponent(account)}/reset`;
        const res = (await this.post(url, {})) as { resetCount?: number };
        return { resetCount: res.resetCount ?? 0 };
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Create a new REST client. The returned client has NO active user — call
 * `.withUser('hank')` to bind one.
 *
 * Example:
 *   const rest = createRestClient();
 *   const hank = rest.withUser('hank');
 *   const rooms = await hank.rooms.list();
 */
export function createRestClient(opts: RestClientOptions = {}): RestClient {
  return new RestClientImpl(opts, null);
}
