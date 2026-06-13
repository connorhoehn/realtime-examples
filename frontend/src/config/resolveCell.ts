// frontend/src/config/resolveCell.ts
//
// Client-side cell discovery (cell phase-2, GATE #1).
//
// Closes the phase-1 loop: instead of connecting straight to a single static
// gateway, the client first asks the cell-router which CELL owns its org, then
// connects directly to that cell's WebSocket URL. The router never sits in the
// WS data path — it answers one HTTP question and the client connects direct
// (see .agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md §3, "STATELESS
// CELL-RESOLVER").
//
// Contract (cell-router/src/server.ts):
//   GET ${cellResolverUrl}/cell?org=<id>     -> { cellId, wsUrl, drainStatus, ... }
//   GET ${cellResolverUrl}/cell  (token hdr) -> resolves from the auth identity
//
// The router's shard-key extractor (cell-router/src/shard-key.ts) reads the
// org from, in precedence order: an org claim in the (unverified) JWT, the
// `?org=` query param, the `sub` claim, then `?userId=`, then a default org.
// We pass BOTH `?org=<org>` (explicit, when we can read it from the token) and
// an `Authorization: Bearer <token>` header so the router can also derive the
// org/user from the token. Anonymous / org-less clients send neither and let
// the router default-org them.
//
// AVAILABILITY: a router blip must NOT hard-fail the client. On any resolver
// error, non-2xx, malformed body, or timeout, we fall back to the supplied
// static url with a console.warn. The result is memoised per session so we
// only hit the router once per page load.

// ---------------------------------------------------------------------------
// Org extraction from the Cognito ID token
// ---------------------------------------------------------------------------

/**
 * Claim names, in precedence order, that may carry the org/tenant id. Mirrors
 * `ORG_CLAIM_KEYS` in cell-router/src/shard-key.ts so the FE places a client
 * on the SAME cell the router would derive from the raw token.
 */
const ORG_CLAIM_KEYS = ['custom:orgId', 'orgId', 'org_id', 'org', 'custom:org_id'] as const;

/**
 * Decode (without verifying) the org id from a Cognito ID token, or undefined
 * when the token is absent / malformed / carries no org claim. Verification is
 * the gateway's job; the router (and this helper) only need the routing key.
 */
export function extractOrgFromToken(idToken: string | null | undefined): string | undefined {
  if (!idToken) return undefined;
  try {
    const parts = idToken.split('.');
    if (parts.length < 2) return undefined;
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')),
    ) as Record<string, unknown>;
    for (const k of ORG_CLAIM_KEYS) {
      const v = payload[k];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Cell-pin persistence (sticky reconnect / DR)
// ---------------------------------------------------------------------------
//
// The server honors a client-supplied cell pin (?cell=<id> / x-cell-id) by
// returning that cell REGARDLESS of drain status (cell-router resolveKnownCell),
// so an existing org stays on its home cell — where its chat/docs/CRDT state
// lives — even when the ring changes (a cell added/drained). To use it the
// client must REMEMBER its cellId and replay it on reconnect. This was the
// "single most load-bearing gap" in the edge-routing review: the server
// supported sticky pins, the client never sent them back.

/** Pluggable per-key cell-pin store (default = localStorage; injectable for tests). */
export interface CellPinStore {
  get(key: string): string | undefined;
  set(key: string, cellId: string): void;
  clear(key: string): void;
}

const CELL_PIN_PREFIX = 'cell-pin:';

/** localStorage-backed pin store, fully guarded for non-browser/blocked-storage runtimes. */
function defaultPinStore(): CellPinStore {
  const ls = typeof localStorage !== 'undefined' ? localStorage : undefined;
  return {
    get: (k) => {
      try { return ls?.getItem(CELL_PIN_PREFIX + k) ?? undefined; } catch { return undefined; }
    },
    set: (k, v) => {
      try { ls?.setItem(CELL_PIN_PREFIX + k, v); } catch { /* storage unavailable/full — ignore */ }
    },
    clear: (k) => {
      try { ls?.removeItem(CELL_PIN_PREFIX + k); } catch { /* ignore */ }
    },
  };
}

/**
 * Invalidate a persisted cell pin. Call this when a WS connect to the cached
 * `wsUrl` FAILS (the cell moved/died) so the next resolve places fresh instead
 * of replaying a dead pin. `org` must be the same key passed to resolveCell.
 */
export function clearCellPin(org: string | undefined, pinStore: CellPinStore = defaultPinStore()): void {
  const key = org?.trim();
  if (key) pinStore.clear(key);
}

// ---------------------------------------------------------------------------
// resolveCell
// ---------------------------------------------------------------------------

export interface ResolveCellArgs {
  /** Cell-router base URL (config.cellResolverUrl). When undefined, no-op. */
  cellResolverUrl?: string;
  /** The static fallback WebSocket url (config.wsUrl). Always the safety net. */
  staticWsUrl: string;
  /** The user's org id, if known (preferred shard key). */
  org?: string;
  /** The auth token (Cognito ID token), passed so the router can derive identity. */
  idToken?: string | null;
  /** Request timeout in ms. Default 3000 — a router blip must not stall connect. */
  timeoutMs?: number;
  /** Injectable fetch (for tests). Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable cell-pin store (for tests). Defaults to a localStorage-backed store. */
  pinStore?: CellPinStore;
}

export interface ResolveCellResult {
  /** The url the client should connect to (resolved cell url, or the static fallback). */
  wsUrl: string;
  /** The resolved cell id, when discovery succeeded. */
  cellId?: string;
  /** The cell's drain status, when discovery succeeded. */
  drainStatus?: string;
  /**
   * Whether the server honored a client-supplied cell pin (sticky existing-org)
   * vs placed fresh on the ring. `false` means our pin didn't apply (the cell
   * moved/vanished) and the persisted pin was updated to the new cell.
   */
  pinned?: boolean;
  /** True when we fell back to the static url (resolver unset, error, or timeout). */
  fellBack: boolean;
}

/** The cell-router /cell response shape we consume. */
interface CellResponse {
  cellId?: string;
  wsUrl?: string;
  drainStatus?: string;
  pinned?: boolean;
}

/**
 * Resolve the owning cell's WebSocket url via the cell-router.
 *
 * - resolver UNSET  -> returns the static url unchanged (back-compat, no fetch).
 * - resolver set    -> GET ${cellResolverUrl}/cell, returns the cell's wsUrl.
 * - error/timeout   -> returns the static url + console.warn (availability).
 */
export async function resolveCell(args: ResolveCellArgs): Promise<ResolveCellResult> {
  const {
    cellResolverUrl,
    staticWsUrl,
    org,
    idToken,
    timeoutMs = 3000,
    fetchImpl,
    pinStore = defaultPinStore(),
  } = args;

  // Back-compat: no resolver configured -> behave exactly like today.
  if (!cellResolverUrl) {
    return { wsUrl: staticWsUrl, fellBack: false };
  }

  // Sticky reconnect: replay a previously-persisted cell pin for this org so the
  // server returns our home cell even if the ring changed (cell added/drained).
  const pinKey = org && org.trim() !== '' ? org.trim() : undefined;
  const persistedPin = pinKey ? pinStore.get(pinKey) : undefined;

  const doFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!doFetch) {
    // No fetch available (exotic runtime) — degrade gracefully.
    console.warn(
      '[cell-discovery] fetch unavailable; falling back to static VITE_WS_URL',
    );
    return { wsUrl: staticWsUrl, fellBack: true };
  }

  // Build GET ${base}/cell[?org=<org>]. The org is the preferred shard key;
  // when we cannot read it the router derives it from the token (or defaults).
  const base = cellResolverUrl.replace(/\/+$/, '');
  const parts: string[] = [];
  if (pinKey) parts.push(`org=${encodeURIComponent(pinKey)}`);
  if (persistedPin) parts.push(`cell=${encodeURIComponent(persistedPin)}`); // replay sticky pin
  const target = parts.length ? `${base}/cell?${parts.join('&')}` : `${base}/cell`;

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : undefined;

  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (idToken) headers.authorization = `Bearer ${idToken}`;

    const res = await doFetch(target, {
      method: 'GET',
      headers,
      signal: controller?.signal,
    });

    if (!res.ok) {
      console.warn(
        `[cell-discovery] resolver returned HTTP ${res.status}; falling back to static VITE_WS_URL`,
      );
      return { wsUrl: staticWsUrl, fellBack: true };
    }

    const body = (await res.json()) as CellResponse;
    if (!body || typeof body.wsUrl !== 'string' || body.wsUrl.trim() === '') {
      console.warn(
        '[cell-discovery] resolver response missing wsUrl; falling back to static VITE_WS_URL',
      );
      return { wsUrl: staticWsUrl, fellBack: true };
    }

    // Persist the authoritative cellId as the org's pin for next reconnect. If
    // the server reports pinned:false our old pin didn't apply (cell moved) —
    // this overwrite self-heals it to the new home cell.
    if (pinKey && typeof body.cellId === 'string' && body.cellId.trim() !== '') {
      pinStore.set(pinKey, body.cellId);
    }

    return {
      wsUrl: body.wsUrl,
      cellId: body.cellId,
      drainStatus: body.drainStatus,
      pinned: body.pinned,
      fellBack: false,
    };
  } catch (err) {
    console.warn(
      `[cell-discovery] resolver error (${(err as Error)?.name ?? 'error'}: ${
        (err as Error)?.message ?? String(err)
      }); falling back to static VITE_WS_URL`,
    );
    return { wsUrl: staticWsUrl, fellBack: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
