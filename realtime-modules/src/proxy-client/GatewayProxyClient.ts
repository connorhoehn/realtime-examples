// realtime-modules/src/proxy-client/GatewayProxyClient.ts
//
// HTTP-shim client for Lambda-native (and any other non-WS) consumers of
// the gateway. Wraps the REST endpoints the gateway exposes today.
//
// REALITY CHECK — current gateway HTTP surface (src/server.ts:863-891):
//   GET  /health
//   GET  /cluster
//   GET  /stats
//   GET  /metrics                  (JSON)
//   GET  /internal/metrics         (Prometheus text — NOT wrapped here)
//   GET  /internal/postmortem      (service-auth gated — NOT wrapped here)
//   POST /hooks/pipeline/:path     (webhook trigger)
//   GET  /*                        (static file serving)
//
// GAPS — the strategic story is "Lambda apps USE gateway-hosted features over
// REST", but the gateway does NOT today expose HTTP endpoints for:
//   - channel publish / broadcast
//   - presence query (who's online in channel X)
//   - chat history fetch
//   - activity feed fetch
//   - pipeline status query
// These methods (publishToChannel / getPresence / getChatHistory /
// getActivityHistory) ARE present on the client surface — they target the
// natural URL shapes (POST /channels/:id/messages, GET /presence/:channel,
// etc.) so callers can adopt this client TODAY and have it light up the
// instant gateway ships the matching routes. Each currently throws a
// ProxyClientHttpError with status 404 from the gateway's static-file
// fallback. See .handoff/proxy-client-export-snippet.txt for the route
// matrix the gateway needs to implement to make these methods real.

import {
    ProxyClientOptions,
    ProxyClientNetworkError,
    ProxyClientHttpError,
    ProxyClientTimeoutError,
    GatewayHealthResponse,
    GatewayClusterInfo,
    GatewayStatsResponse,
    GatewayMetricsResponse,
    PipelineWebhookResponse,
    TriggerPipelineWebhookOptions,
    ChatMessage,
    PresenceEntry,
    ActivityEvent,
} from './types';

const DEFAULT_TIMEOUT_MS = 5_000;

interface RequestOptions {
    method: 'GET' | 'POST';
    path: string;
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    headers?: Record<string, string>;
}

export class GatewayProxyClient {
    private readonly baseUrl: string;
    private readonly authToken?: string;
    private readonly fetchImpl: typeof fetch;
    private readonly timeoutMs: number;

    constructor(opts: ProxyClientOptions) {
        if (!opts || typeof opts.gatewayUrl !== 'string' || opts.gatewayUrl.length === 0) {
            throw new TypeError('GatewayProxyClient: gatewayUrl is required');
        }
        // Strip trailing slash so URL composition stays a clean `${base}/path`.
        this.baseUrl = opts.gatewayUrl.replace(/\/+$/, '');
        this.authToken = opts.authToken;
        const f = opts.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
        if (typeof f !== 'function') {
            throw new TypeError(
                'GatewayProxyClient: no fetch implementation available. Pass `fetch` in options or run on Node 18+.',
            );
        }
        this.fetchImpl = f;
        this.timeoutMs = opts.timeout ?? DEFAULT_TIMEOUT_MS;
    }

    // ---- Endpoints that EXIST on the gateway today ----------------------

    /** `GET /health` — gateway health probe (Redis / cluster / pipeline / DDB). */
    async getHealth(): Promise<GatewayHealthResponse> {
        return this.request<GatewayHealthResponse>({ method: 'GET', path: '/health' });
    }

    /** `GET /cluster` — cluster membership / node info. */
    async getClusterInfo(): Promise<GatewayClusterInfo> {
        return this.request<GatewayClusterInfo>({ method: 'GET', path: '/cluster' });
    }

    /** `GET /stats` — per-service stats. */
    async getStats(): Promise<GatewayStatsResponse> {
        return this.request<GatewayStatsResponse>({ method: 'GET', path: '/stats' });
    }

    /** `GET /metrics` — JSON metrics (connections / messages / crdt / redis / uptime). */
    async getMetrics(): Promise<GatewayMetricsResponse> {
        return this.request<GatewayMetricsResponse>({ method: 'GET', path: '/metrics' });
    }

    /**
     * `POST /hooks/pipeline/:path` — trigger a pipeline run via the existing
     * webhook endpoint. When the gateway has PIPELINE_WEBHOOK_SECRET set the
     * caller must compute the HMAC-SHA256 signature and pass it via
     * `opts.signature` (format: `sha256=<hex>` over the JSON-encoded body).
     */
    async triggerPipelineWebhook(
        webhookPath: string,
        payload: unknown,
        opts: TriggerPipelineWebhookOptions = {},
    ): Promise<PipelineWebhookResponse> {
        if (!webhookPath || typeof webhookPath !== 'string') {
            throw new TypeError('triggerPipelineWebhook: webhookPath is required');
        }
        const cleaned = webhookPath.replace(/^\/+/, '').replace(/\/+$/, '');
        const headers: Record<string, string> = {};
        if (opts.signature) headers['x-webhook-signature'] = opts.signature;
        return this.request<PipelineWebhookResponse>({
            method: 'POST',
            path: `/hooks/pipeline/${cleaned}`,
            body: payload,
            headers,
        });
    }

    // ---- Endpoints the gateway DOES NOT expose yet (gap-wrappers) -------
    //
    // These call the natural HTTP shape and will currently 404. They are
    // present so consumers can wire the client now and the surface lights
    // up the moment the matching gateway routes ship. The unit tests
    // exercise them against a mock fetch — they will NOT pass against a
    // real gateway today.

    /**
     * STUB — gateway does not yet expose this endpoint. When implemented,
     * publishes a payload to all WS subscribers of `channel` via the gateway's
     * message router. Returns the number of subscribers the gateway fanned
     * out to. Today this 404s.
     */
    async publishToChannel(
        channel: string,
        payload: unknown,
    ): Promise<{ delivered: number }> {
        if (!channel) throw new TypeError('publishToChannel: channel is required');
        return this.request<{ delivered: number }>({
            method: 'POST',
            path: `/api/channels/${encodeURIComponent(channel)}/messages`,
            body: { payload },
        });
    }

    /**
     * STUB — gateway does not yet expose this endpoint. When implemented,
     * returns the current presence roster for `channel`. Today this 404s.
     */
    async getPresence(channel: string): Promise<{ users: PresenceEntry[] }> {
        if (!channel) throw new TypeError('getPresence: channel is required');
        return this.request<{ users: PresenceEntry[] }>({
            method: 'GET',
            path: `/api/presence/${encodeURIComponent(channel)}`,
        });
    }

    /**
     * STUB — gateway does not yet expose this endpoint. When implemented,
     * returns chat history for `channel`, optionally bounded by `limit` and
     * pagination cursor `before` (a message id). Today this 404s.
     */
    async getChatHistory(
        channel: string,
        opts: { limit?: number; before?: string } = {},
    ): Promise<ChatMessage[]> {
        if (!channel) throw new TypeError('getChatHistory: channel is required');
        return this.request<ChatMessage[]>({
            method: 'GET',
            path: `/api/chat/${encodeURIComponent(channel)}/history`,
            query: { limit: opts.limit, before: opts.before },
        });
    }

    /**
     * STUB — gateway does not yet expose this endpoint. When implemented,
     * returns activity events for `channel`. Today this 404s.
     */
    async getActivityHistory(
        channel: string,
        opts: { limit?: number } = {},
    ): Promise<ActivityEvent[]> {
        if (!channel) throw new TypeError('getActivityHistory: channel is required');
        return this.request<ActivityEvent[]>({
            method: 'GET',
            path: `/api/activity/${encodeURIComponent(channel)}/history`,
            query: { limit: opts.limit },
        });
    }

    // ---- Internal -------------------------------------------------------

    private async request<T>(opts: RequestOptions): Promise<T> {
        const url = this.buildUrl(opts.path, opts.query);
        const headers: Record<string, string> = {
            Accept: 'application/json',
            ...(opts.headers ?? {}),
        };
        if (this.authToken) headers['Authorization'] = `Bearer ${this.authToken}`;

        const init: RequestInit = { method: opts.method, headers };
        if (opts.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(opts.body);
        }

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
        init.signal = controller.signal;

        let response: Response;
        try {
            response = await this.fetchImpl(url, init);
        } catch (err: unknown) {
            clearTimeout(timeoutHandle);
            // AbortError indicates our timeout fired; all other thrown errors
            // are network-layer failures (DNS, refused, reset, etc.).
            if (isAbortError(err)) {
                throw new ProxyClientTimeoutError(
                    `Request to ${opts.method} ${opts.path} timed out after ${this.timeoutMs}ms`,
                    this.timeoutMs,
                );
            }
            throw new ProxyClientNetworkError(
                `Network error calling ${opts.method} ${opts.path}: ${describeError(err)}`,
                err,
            );
        }
        clearTimeout(timeoutHandle);

        if (!response.ok) {
            let body: string | undefined;
            try {
                body = await response.text();
            } catch {
                body = undefined;
            }
            throw new ProxyClientHttpError(
                `Gateway returned ${response.status} for ${opts.method} ${opts.path}`,
                response.status,
                body,
            );
        }

        // 204 No Content paths — preserve type T as undefined to the caller.
        if (response.status === 204) return undefined as unknown as T;

        try {
            return (await response.json()) as T;
        } catch (err) {
            throw new ProxyClientNetworkError(
                `Failed to parse JSON response from ${opts.method} ${opts.path}: ${describeError(err)}`,
                err,
            );
        }
    }

    private buildUrl(
        path: string,
        query?: Record<string, string | number | undefined>,
    ): string {
        const url = new URL(`${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`);
        if (query) {
            for (const [k, v] of Object.entries(query)) {
                if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
            }
        }
        return url.toString();
    }
}

function isAbortError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const name = (err as { name?: unknown }).name;
    return name === 'AbortError';
}

function describeError(err: unknown): string {
    if (err instanceof Error) return err.message;
    try {
        return String(err);
    } catch {
        return '<unknown>';
    }
}
