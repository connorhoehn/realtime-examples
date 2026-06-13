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

    recordResolution(cellId: string, source: string): void {
        this.resolveTotal += 1;
        this.cellResolutions.set(cellId, (this.cellResolutions.get(cellId) ?? 0) + 1);
        this.sourceCounts.set(source, (this.sourceCounts.get(source) ?? 0) + 1);
    }

    recordError(): void {
        this.resolveErrors += 1;
    }

    /** Snapshot for tests / introspection. */
    snapshot(): {
        resolveTotal: number;
        resolveErrors: number;
        perCell: Record<string, number>;
        perSource: Record<string, number>;
    } {
        return {
            resolveTotal: this.resolveTotal,
            resolveErrors: this.resolveErrors,
            perCell: Object.fromEntries(this.cellResolutions),
            perSource: Object.fromEntries(this.sourceCounts),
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

        return lines.join('\n') + '\n';
    }
}

function escapeLabel(v: string): string {
    return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}
