// cell-router/src/server.ts
//
// The cell router HTTP surface.
//
// ROUTER APPROACH — STATELESS CELL-RESOLVER (not an L7 WS proxy) for Phase-1.
// ----------------------------------------------------------------------------
// The design doc (§3) leaves v1 open between (a) an L7 router that terminates
// the WS upgrade and PROXIES it to the owning cell, and (b) a per-cell
// DNS/discovery optimisation where the client connects directly to its cell.
// For the smallest correct Phase-1 thesis-prover we ship a STATELESS
// CELL-RESOLVER:
//
//   GET /cell?org=<id>            -> { cellId, wsUrl, ... }
//   GET /cell  (token in header)  -> resolves from the auth token's identity
//
// The client calls /cell once, learns its owning cell's wsUrl, and connects
// its WebSocket DIRECTLY to that cell. The router never sits in the WS data
// path, holds no per-connection state, and can be N flat replicas behind a
// plain Service.
//
// WHY this over the L7 WS proxy for Phase-1:
//   + Cheapest correct thing — no WS upgrade handling, no socket pumping, no
//     half-open/backpressure proxy bugs to chase. The thesis (bulkhead: one
//     cell's overload can't touch another) is provable with direct-connect.
//   + Keeps the router off the steady-state data path entirely (the doc's
//     own "cutting the router out of the steady-state data path" optimisation,
//     achieved by construction).
//   + The routing DECISION is identical either way (getNode(orgId)); a Phase-2
//     L7 proxy can reuse CellResolver verbatim and just add the upgrade pump.
//   - Tradeoff: requires a tiny client-side step (call /cell, then connect to
//     the returned wsUrl). The gateway FE already does a connect handshake, so
//     this is one extra fetch, not a new protocol. The L7-proxy alternative is
//     client-transparent but adds a stateful hop the doc explicitly says to
//     keep "dumb"; for Phase-1 the resolver removes that hop instead of taming
//     it.

import * as http from 'http';
import { CellResolver } from './cell-resolver';
import { resolveRequest } from './resolve-request';
import { RouterMetrics } from './metrics';
import { MutableShardRegistry, CellDrainStatus } from './types';

/** Authorizes an operator write request (drain/undrain). Return true to allow. */
export type RouterAuthorizer = (req: http.IncomingMessage) => boolean;

export interface RouterServerOptions {
    resolver: CellResolver;
    metrics?: RouterMetrics;
    /** Dynamic registry — enables operator write endpoints + /fleet. Absent => static mode (501). */
    registry?: MutableShardRegistry;
    /** Authorize operator writes. Absent => operator write endpoints respond 401 (locked). */
    authorize?: RouterAuthorizer;
}

export class RouterServer {
    private readonly resolver: CellResolver;
    readonly metrics: RouterMetrics;
    private readonly registry?: MutableShardRegistry;
    private readonly authorize?: RouterAuthorizer;
    private server: http.Server | null = null;

    constructor(opts: RouterServerOptions) {
        this.resolver = opts.resolver;
        this.metrics = opts.metrics ?? new RouterMetrics();
        this.registry = opts.registry;
        this.authorize = opts.authorize;
    }

    /** The request handler — exported separately so tests can drive it directly. */
    handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
        let url: URL;
        try {
            url = new URL(req.url ?? '/', 'http://localhost');
        } catch {
            url = new URL('http://localhost/');
        }
        const pathname = url.pathname;
        const method = req.method ?? 'GET';

        // --- read endpoints (GET) ---
        if (pathname === '/healthz' || pathname === '/livez') {
            if (method !== 'GET') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            this.refreshGauges();
            return this.sendJson(res, 200, {
                status: 'ok',
                cells: this.resolver.routableCellIds(),
                ring: this.resolver.ringStats(),
                placement: this.resolver.placementName(),
            });
        }

        if (pathname === '/metrics') {
            if (method !== 'GET') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            this.refreshGauges();
            res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
            res.end(this.metrics.render());
            return;
        }

        if (pathname === '/cell') {
            if (method !== 'GET') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            return this.handleResolve(req, res);
        }

        // --- operator surface ---
        if (pathname === '/fleet') {
            if (method !== 'GET') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            return this.handleFleet(res);
        }

        if (pathname === '/cell/lookup') {
            if (method !== 'GET') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            return this.handleLookup(url, res);
        }

        const drainMatch = /^\/cell\/([^/]+)\/(drain|undrain)$/.exec(pathname);
        if (drainMatch) {
            if (method !== 'POST') return this.sendJson(res, 405, { error: 'method_not_allowed' });
            const cellId = decodeURIComponent(drainMatch[1]!);
            const status: CellDrainStatus = drainMatch[2] === 'drain' ? 'draining' : 'active';
            return this.handleDrainWrite(req, res, cellId, status);
        }

        this.sendJson(res, 404, { error: 'not_found' });
    };

    private handleResolve(req: http.IncomingMessage, res: http.ServerResponse): void {
        try {
            const resolution = resolveRequest(this.resolver, {
                url: req.url,
                headers: req.headers as Record<string, string | string[] | undefined>,
            });
            this.metrics.recordResolution(resolution.cell.cellId, resolution.shardKeySource);
            this.sendJson(res, 200, {
                shardKey: resolution.shardKey,
                shardKeySource: resolution.shardKeySource,
                cellId: resolution.cell.cellId,
                wsUrl: resolution.cell.wsUrl,
                drainStatus: resolution.cell.drainStatus,
                // `pinned: true` => this is an EXISTING org honored on its
                // (possibly saturated) home cell; `false` => fresh ring
                // placement onto an active cell. The client SHOULD persist
                // cellId and send it back as ?cell=/x-cell-id on reconnect.
                pinned: resolution.pinned,
            });
        } catch (err) {
            this.metrics.recordError();
            this.sendJson(res, 503, { error: 'resolution_failed', message: (err as Error).message });
        }
    }

    /** 401 if no authorizer or it rejects; returns false when it has responded. */
    private requireAuth(req: http.IncomingMessage, res: http.ServerResponse): boolean {
        if (!this.authorize || !this.authorize(req)) {
            this.sendJson(res, 401, { error: 'unauthorized' });
            return false;
        }
        return true;
    }

    /** 501 in static mode (no dynamic registry); returns false when it has responded. */
    private requireDynamic(res: http.ServerResponse): boolean {
        if (!this.registry) {
            this.sendJson(res, 501, {
                error: 'not_implemented',
                message: 'operator endpoints require dynamic registry mode',
            });
            return false;
        }
        return true;
    }

    private handleDrainWrite(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        cellId: string,
        status: CellDrainStatus,
    ): void {
        if (!this.requireAuth(req, res)) return;
        if (!this.requireDynamic(res)) return;
        const reg = this.registry!;
        const existing = reg.getCell(cellId);
        if (!existing) return this.sendJson(res, 404, { error: 'cell_not_found', cellId });
        // 409: refuse to undrain a FAILED cell — the poller (not the operator)
        // clears 'failed'->'active' on sustained health; undraining would
        // re-attract new orgs onto a still-faulted cell.
        if (status === 'active' && existing.drainStatus === 'failed') {
            return this.sendJson(res, 409, {
                error: 'conflict',
                message: 'cell is failed (not draining); cannot undrain a faulted cell',
                cellId,
                drainStatus: existing.drainStatus,
            });
        }
        void reg
            .setDrainStatus(cellId, status)
            .then((applied) => {
                this.metrics.recordDrainWrite();
                this.refreshGauges();
                this.sendJson(res, applied ? 200 : 404, { cellId, drainStatus: status, applied });
            })
            .catch((err) =>
                this.sendJson(res, 503, { error: 'write_failed', message: (err as Error).message }),
            );
    }

    private handleFleet(res: http.ServerResponse): void {
        if (!this.requireDynamic(res)) return;
        const cells = this.registry!.listCells();
        const countsByStatus: Record<string, number> = {};
        for (const c of cells) countsByStatus[c.drainStatus] = (countsByStatus[c.drainStatus] ?? 0) + 1;
        this.sendJson(res, 200, {
            cells,
            routable: this.resolver.routableCellIds(),
            ring: this.resolver.ringStats(),
            countsByStatus,
            placement: this.resolver.placementName(),
        });
    }

    private handleLookup(url: URL, res: http.ServerResponse): void {
        try {
            // Operator "where would org=X land?" probe — resolve WITHOUT
            // recording a resolution metric (contrast handleResolve).
            const resolution = resolveRequest(this.resolver, {
                url: `/?${url.searchParams.toString()}`,
                headers: {},
            });
            this.sendJson(res, 200, {
                shardKey: resolution.shardKey,
                shardKeySource: resolution.shardKeySource,
                cellId: resolution.cell.cellId,
                wsUrl: resolution.cell.wsUrl,
                drainStatus: resolution.cell.drainStatus,
                pinned: resolution.pinned,
            });
        } catch (err) {
            this.sendJson(res, 503, { error: 'resolution_failed', message: (err as Error).message });
        }
    }

    /** Push a live registry/ring snapshot into the metrics gauges (lazy, on read/scrape). */
    private refreshGauges(): void {
        if (this.registry) {
            const cells = this.registry.listCells();
            const byStatus: Record<string, number> = {};
            const load: Record<string, { live: number; max: number }> = {};
            let newest = 0;
            for (const c of cells) {
                byStatus[c.drainStatus] = (byStatus[c.drainStatus] ?? 0) + 1;
                if (typeof c.lastHealthAt === 'number') newest = Math.max(newest, c.lastHealthAt);
                if (c.load) load[c.cellId] = c.load;
            }
            this.metrics.setCellsByStatus(byStatus);
            this.metrics.setCellLoad(load);
            this.metrics.setRegistryRefreshAgeSeconds(newest > 0 ? (Date.now() - newest) / 1000 : -1);
        }
        this.metrics.setRoutableCells(this.resolver.routableCellIds().length);
    }

    private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
        const payload = JSON.stringify(body);
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(payload);
    }

    listen(port: number, host = '0.0.0.0'): Promise<http.Server> {
        return new Promise((resolve) => {
            this.server = http.createServer(this.handle);
            this.server.listen(port, host, () => resolve(this.server as http.Server));
        });
    }

    close(): Promise<void> {
        return new Promise((resolve, reject) => {
            if (!this.server) return resolve();
            this.server.close((err) => (err ? reject(err) : resolve()));
        });
    }
}
