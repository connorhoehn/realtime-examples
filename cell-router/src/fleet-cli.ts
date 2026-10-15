// cell-router/src/fleet-cli.ts
//
// Operator CLI for the cell-router control plane. The drain/cordon/fleet/lookup
// HTTP endpoints (server.ts) are otherwise only reachable via raw curl; this is
// the SRE-facing tool to drive them during an incident or a rollout.
//
// Subcommands:
//   status                 GET  /fleet         — cells + drain status + load
//   lookup <org>           GET  /cell/lookup   — where would org=<id> land?
//   drain  <cellId>        POST /cell/:id/drain   — cordon a cell (no new orgs)
//   undrain <cellId>       POST /cell/:id/undrain — return a cell to rotation
//
// Config (flag overrides env):
//   --router <url>   | CELL_ROUTER_URL          (required)
//   --token  <tok>   | CELL_ROUTER_ADMIN_TOKEN  (required for drain/undrain)
//
// The core is `runCellFleet(argv, deps)` — pure + injectable (fetch/env/log) so
// it is fully unit-testable; bin/cell-fleet.mjs is a thin process wrapper.

export interface FleetCliDeps {
    fetchImpl: typeof fetch;
    env: Record<string, string | undefined>;
    log: (line: string) => void;
    err: (line: string) => void;
}

const USAGE = `cell-fleet — operator CLI for the cell-router control plane

Usage:
  cell-fleet status
  cell-fleet lookup <org>
  cell-fleet drain <cellId>
  cell-fleet undrain <cellId>

Options:
  --router <url>   cell-router base URL   (or env CELL_ROUTER_URL)
  --token  <tok>   operator admin token  (or env CELL_ROUTER_ADMIN_TOKEN; drain/undrain)`;

interface ParsedArgs {
    cmd?: string;
    positional: string[];
    router?: string;
    token?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
    const out: ParsedArgs = { positional: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] ?? '';
        if (a === '--router') out.router = argv[++i] ?? '';
        else if (a === '--token') out.token = argv[++i] ?? '';
        else if (a.startsWith('--router=')) out.router = a.slice('--router='.length);
        else if (a.startsWith('--token=')) out.token = a.slice('--token='.length);
        else if (!out.cmd) out.cmd = a;
        else out.positional.push(a);
    }
    return out;
}

function fmtCell(c: {
    cellId: string;
    drainStatus: string;
    wsUrl?: string;
    load?: { live: number; max: number };
}): string {
    const load = c.load ? `${c.load.live}/${c.load.max}` : '-';
    const pct = c.load && c.load.max > 0 ? ` (${Math.round((c.load.live / c.load.max) * 100)}%)` : '';
    return `  ${c.cellId.padEnd(16)} ${c.drainStatus.padEnd(10)} load=${load}${pct}`;
}

/** Run the CLI. Returns a process exit code (0 = success). Pure/injectable. */
export async function runCellFleet(argv: string[], deps: FleetCliDeps): Promise<number> {
    const { fetchImpl, env, log, err } = deps;
    const args = parseArgs(argv);

    if (!args.cmd || args.cmd === 'help' || args.cmd === '--help' || args.cmd === '-h') {
        log(USAGE);
        return args.cmd ? 0 : 1;
    }

    const router = (args.router ?? env.CELL_ROUTER_URL ?? '').replace(/\/+$/, '');
    if (!router) {
        err('error: --router <url> or CELL_ROUTER_URL is required');
        return 2;
    }
    const token = args.token ?? env.CELL_ROUTER_ADMIN_TOKEN;

    const authHeaders = (): Record<string, string> =>
        token ? { authorization: `Bearer ${token}` } : {};

    try {
        switch (args.cmd) {
            case 'status': {
                const res = await fetchImpl(`${router}/fleet`, { method: 'GET' });
                if (!res.ok) return failHttp(err, 'status', res.status);
                const body = (await res.json()) as {
                    cells: Array<{ cellId: string; drainStatus: string; wsUrl?: string; load?: { live: number; max: number } }>;
                    countsByStatus?: Record<string, number>;
                    routable?: string[];
                };
                const cells = [...(body.cells ?? [])].sort((a, b) => a.cellId.localeCompare(b.cellId));
                log(`fleet: ${cells.length} cells | routable: ${(body.routable ?? []).length} | ${JSON.stringify(body.countsByStatus ?? {})}`);
                for (const c of cells) log(fmtCell(c));
                return 0;
            }
            case 'lookup': {
                const org = args.positional[0];
                if (!org) { err('error: lookup requires <org>'); return 2; }
                const res = await fetchImpl(`${router}/cell/lookup?org=${encodeURIComponent(org)}`, { method: 'GET' });
                if (!res.ok) return failHttp(err, 'lookup', res.status);
                const b = (await res.json()) as { cellId?: string; wsUrl?: string; drainStatus?: string; pinned?: boolean };
                log(`org=${org} -> cell=${b.cellId} (${b.drainStatus}) ${b.wsUrl ?? ''}${b.pinned ? ' [pinned]' : ''}`);
                return 0;
            }
            case 'drain':
            case 'undrain': {
                const cellId = args.positional[0];
                if (!cellId) { err(`error: ${args.cmd} requires <cellId>`); return 2; }
                if (!token) { err(`error: ${args.cmd} requires --token or CELL_ROUTER_ADMIN_TOKEN`); return 2; }
                const res = await fetchImpl(`${router}/cell/${encodeURIComponent(cellId)}/${args.cmd}`, {
                    method: 'POST',
                    headers: authHeaders(),
                });
                if (!res.ok) {
                    let detail = '';
                    try { detail = ' ' + JSON.stringify(await res.json()); } catch { /* ignore */ }
                    err(`error: ${args.cmd} ${cellId} failed — HTTP ${res.status}${detail}`);
                    return 1;
                }
                const b = (await res.json()) as { cellId: string; drainStatus: string; applied: boolean };
                log(`${cellId} -> ${b.drainStatus} (applied=${b.applied})`);
                return 0;
            }
            default:
                err(`error: unknown command '${args.cmd}'`);
                log(USAGE);
                return 2;
        }
    } catch (e) {
        err(`error: ${(e as Error)?.message ?? String(e)}`);
        return 1;
    }
}

function failHttp(err: (s: string) => void, cmd: string, status: number): number {
    err(`error: ${cmd} failed — HTTP ${status}`);
    return 1;
}
