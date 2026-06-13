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

export interface RouterServerOptions {
    resolver: CellResolver;
    metrics?: RouterMetrics;
}

export class RouterServer {
    private readonly resolver: CellResolver;
    readonly metrics: RouterMetrics;
    private server: http.Server | null = null;

    constructor(opts: RouterServerOptions) {
        this.resolver = opts.resolver;
        this.metrics = opts.metrics ?? new RouterMetrics();
    }

    /** The request handler — exported separately so tests can drive it directly. */
    handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
        let pathname = '/';
        try {
            pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        } catch {
            /* default '/' */
        }

        if (req.method !== 'GET') {
            this.sendJson(res, 405, { error: 'method_not_allowed' });
            return;
        }

        if (pathname === '/healthz' || pathname === '/livez') {
            this.sendJson(res, 200, {
                status: 'ok',
                cells: this.resolver.routableCellIds(),
                ring: this.resolver.ringStats(),
            });
            return;
        }

        if (pathname === '/metrics') {
            res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
            res.end(this.metrics.render());
            return;
        }

        if (pathname === '/cell') {
            this.handleResolve(req, res);
            return;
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
