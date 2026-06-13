// cell-router/src/metrics.ts
//
// Tiny dependency-free Prometheus text-format exposition. Tracks per-cell
// resolution counts + key-source counts. No prom-client dependency (keep deps
// minimal: node http + DC only, per the Phase-1 scope).

export class RouterMetrics {
    /** per-cell resolution counts: cellId -> count */
    private readonly cellResolutions = new Map<string, number>();
    /** per-source counts: 'org' | 'user' | 'default' -> count */
    private readonly sourceCounts = new Map<string, number>();
    /** total resolution requests served */
    private resolveTotal = 0;
    /** resolution errors (unknown key / no routable cell) */
    private resolveErrors = 0;
    // --- control-plane observability gauges (Wave 2a) ---
    private routableCells = 0;
    private registryRefreshAgeSeconds = -1;
    private cellsByStatus = new Map<string, number>();
    private drainWrites = 0;
    /** per-cell observed connection load: cellId -> {live,max} */
    private cellLoad = new Map<string, { live: number; max: number }>();

    recordResolution(cellId: string, source: string): void {
        this.resolveTotal += 1;
        this.cellResolutions.set(cellId, (this.cellResolutions.get(cellId) ?? 0) + 1);
        this.sourceCounts.set(source, (this.sourceCounts.get(source) ?? 0) + 1);
    }

    recordError(): void {
        this.resolveErrors += 1;
    }

    /** Operator drain/undrain write applied. */
    recordDrainWrite(): void {
        this.drainWrites += 1;
    }

    /** Cells currently in the routable ring. */
    setRoutableCells(n: number): void {
        this.routableCells = n;
    }

    /** Seconds since the newest cell health stamp (-1 if unknown) — staleness signal. */
    setRegistryRefreshAgeSeconds(s: number): void {
        this.registryRefreshAgeSeconds = s;
    }

    /** Cell counts grouped by drainStatus. */
    setCellsByStatus(counts: Record<string, number>): void {
        this.cellsByStatus = new Map(Object.entries(counts));
    }

    /** Per-cell observed connection load ({live,max}); cells without a reading are omitted. */
    setCellLoad(load: Record<string, { live: number; max: number }>): void {
        this.cellLoad = new Map(Object.entries(load));
    }

    /** Snapshot for tests / introspection. */
    snapshot(): {
        resolveTotal: number;
        resolveErrors: number;
        perCell: Record<string, number>;
        perSource: Record<string, number>;
        routableCells: number;
        drainWrites: number;
        cellsByStatus: Record<string, number>;
    } {
        return {
            resolveTotal: this.resolveTotal,
            resolveErrors: this.resolveErrors,
            perCell: Object.fromEntries(this.cellResolutions),
            perSource: Object.fromEntries(this.sourceCounts),
            routableCells: this.routableCells,
            drainWrites: this.drainWrites,
            cellsByStatus: Object.fromEntries(this.cellsByStatus),
        };
    }

    /** Render Prometheus text exposition format. */
    render(): string {
        const lines: string[] = [];

        lines.push('# HELP cell_router_resolutions_total Total cell resolutions served.');
        lines.push('# TYPE cell_router_resolutions_total counter');
        lines.push(`cell_router_resolutions_total ${this.resolveTotal}`);

        lines.push('# HELP cell_router_resolution_errors_total Resolutions that failed.');
        lines.push('# TYPE cell_router_resolution_errors_total counter');
        lines.push(`cell_router_resolution_errors_total ${this.resolveErrors}`);

        lines.push('# HELP cell_router_cell_resolutions_total Resolutions per owning cell.');
        lines.push('# TYPE cell_router_cell_resolutions_total counter');
        for (const [cellId, count] of this.cellResolutions) {
            lines.push(`cell_router_cell_resolutions_total{cell="${escapeLabel(cellId)}"} ${count}`);
        }

        lines.push('# HELP cell_router_shard_key_source_total Resolutions per shard-key source.');
        lines.push('# TYPE cell_router_shard_key_source_total counter');
        for (const [source, count] of this.sourceCounts) {
            lines.push(`cell_router_shard_key_source_total{source="${escapeLabel(source)}"} ${count}`);
        }

        lines.push('# HELP cell_router_routable_cells Cells currently in the routable ring.');
        lines.push('# TYPE cell_router_routable_cells gauge');
        lines.push(`cell_router_routable_cells ${this.routableCells}`);

        lines.push('# HELP cell_router_registry_refresh_age_seconds Seconds since the newest cell health stamp (-1 if unknown).');
        lines.push('# TYPE cell_router_registry_refresh_age_seconds gauge');
        lines.push(`cell_router_registry_refresh_age_seconds ${this.registryRefreshAgeSeconds}`);

        lines.push('# HELP cell_router_cells_by_status Cells grouped by drain status.');
        lines.push('# TYPE cell_router_cells_by_status gauge');
        for (const [status, count] of this.cellsByStatus) {
            lines.push(`cell_router_cells_by_status{status="${escapeLabel(status)}"} ${count}`);
        }

        lines.push('# HELP cell_router_drain_writes_total Operator drain/undrain writes applied.');
        lines.push('# TYPE cell_router_drain_writes_total counter');
        lines.push(`cell_router_drain_writes_total ${this.drainWrites}`);

        if (this.cellLoad.size > 0) {
            let fleetLive = 0;
            let fleetMax = 0;
            lines.push('# HELP cell_router_cell_live_connections Observed live connections per cell (from /ready).');
            lines.push('# TYPE cell_router_cell_live_connections gauge');
            for (const [cellId, { live, max }] of this.cellLoad) {
                lines.push(`cell_router_cell_live_connections{cell="${escapeLabel(cellId)}"} ${live}`);
                fleetLive += live;
                fleetMax += max;
            }
            lines.push('# HELP cell_router_fleet_live_connections Sum of observed live connections across all cells.');
            lines.push('# TYPE cell_router_fleet_live_connections gauge');
            lines.push(`cell_router_fleet_live_connections ${fleetLive}`);
            lines.push('# HELP cell_router_fleet_connection_capacity Sum of connection capacity across all cells.');
            lines.push('# TYPE cell_router_fleet_connection_capacity gauge');
            lines.push(`cell_router_fleet_connection_capacity ${fleetMax}`);
        }

        return lines.join('\n') + '\n';
    }
}

function escapeLabel(v: string): string {
    return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}
