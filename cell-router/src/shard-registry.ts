// cell-router/src/shard-registry.ts
//
// Phase-1 STATIC shard registry. Source of truth for cell -> endpoint /
// drain-status mapping, loaded from config (a JSON string or a mounted file).
//
// Designed so a Phase-2 dynamic backend (DDB / etcd-shaped store) can
// implement the same `ShardRegistry` interface and swap in unchanged.

import * as fs from 'fs';
import { CellDescriptor, CellDrainStatus, ShardRegistry } from './types';

const VALID_DRAIN_STATUSES: ReadonlySet<CellDrainStatus> = new Set<CellDrainStatus>([
    'active',
    'draining',
    'saturated',
]);

export class ShardRegistryError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ShardRegistryError';
    }
}

/**
 * Validate + normalise a raw cell entry into a {@link CellDescriptor}.
 * Throws {@link ShardRegistryError} on any structural problem so a
 * mis-configured registry fails loudly at boot rather than silently routing
 * to nowhere.
 */
function parseCell(raw: unknown, index: number): CellDescriptor {
    if (raw === null || typeof raw !== 'object') {
        throw new ShardRegistryError(`cell[${index}] is not an object`);
    }
    const obj = raw as Record<string, unknown>;

    const cellId = obj.cellId;
    if (typeof cellId !== 'string' || cellId.trim() === '') {
        throw new ShardRegistryError(`cell[${index}].cellId must be a non-empty string`);
    }

    const wsUrl = obj.wsUrl;
    if (typeof wsUrl !== 'string' || wsUrl.trim() === '') {
        throw new ShardRegistryError(`cell[${index}] (${cellId}).wsUrl must be a non-empty string`);
    }

    // drainStatus is optional in config; defaults to 'active'.
    let drainStatus: CellDrainStatus = 'active';
    if (obj.drainStatus !== undefined) {
        if (
            typeof obj.drainStatus !== 'string' ||
            !VALID_DRAIN_STATUSES.has(obj.drainStatus as CellDrainStatus)
        ) {
            throw new ShardRegistryError(
                `cell[${index}] (${cellId}).drainStatus must be one of: ${[...VALID_DRAIN_STATUSES].join(', ')}`,
            );
        }
        drainStatus = obj.drainStatus as CellDrainStatus;
    }

    return { cellId, wsUrl, drainStatus };
}

/**
 * Parse a registry document (already JSON.parse'd) into validated cells.
 *
 * Accepts either:
 *   - `{ "cells": [ ... ] }`  (preferred — leaves room for top-level metadata)
 *   - `[ ... ]`               (a bare array of cells)
 */
export function parseRegistryDocument(doc: unknown): CellDescriptor[] {
    let rawCells: unknown;
    if (Array.isArray(doc)) {
        rawCells = doc;
    } else if (doc && typeof doc === 'object' && Array.isArray((doc as Record<string, unknown>).cells)) {
        rawCells = (doc as Record<string, unknown>).cells;
    } else {
        throw new ShardRegistryError(
            'registry document must be an array of cells or an object with a "cells" array',
        );
    }

    const cells = (rawCells as unknown[]).map(parseCell);

    if (cells.length === 0) {
        throw new ShardRegistryError('registry must define at least one cell');
    }

    // Reject duplicate cellIds — a duplicate would silently double-weight a
    // node in the ring and make resolution non-deterministic across reloads.
    const seen = new Set<string>();
    for (const c of cells) {
        if (seen.has(c.cellId)) {
            throw new ShardRegistryError(`duplicate cellId: ${c.cellId}`);
        }
        seen.add(c.cellId);
    }

    return cells;
}

/**
 * Static, immutable Phase-1 shard registry.
 *
 * Construct via {@link StaticShardRegistry.fromJson} /
 * {@link StaticShardRegistry.fromFile} / {@link StaticShardRegistry.fromEnv}.
 */
export class StaticShardRegistry implements ShardRegistry {
    private readonly cells: CellDescriptor[];
    private readonly byId: Map<string, CellDescriptor>;

    constructor(cells: CellDescriptor[]) {
        // Defensive copy; the registry is immutable in Phase-1.
        this.cells = cells.map((c) => ({ ...c }));
        this.byId = new Map(this.cells.map((c) => [c.cellId, c]));
    }

    /** Build from a JSON string (e.g. the value of `CELL_REGISTRY_JSON`). */
    static fromJson(json: string): StaticShardRegistry {
        let doc: unknown;
        try {
            doc = JSON.parse(json);
        } catch (err) {
            throw new ShardRegistryError(`invalid registry JSON: ${(err as Error).message}`);
        }
        return new StaticShardRegistry(parseRegistryDocument(doc));
    }

    /** Build from a mounted JSON file (e.g. `CELL_REGISTRY_FILE`). */
    static fromFile(path: string): StaticShardRegistry {
        let contents: string;
        try {
            contents = fs.readFileSync(path, 'utf8');
        } catch (err) {
            throw new ShardRegistryError(`cannot read registry file ${path}: ${(err as Error).message}`);
        }
        return StaticShardRegistry.fromJson(contents);
    }

    /**
     * Build from the environment. Precedence:
     *   1. `CELL_REGISTRY_JSON`  — inline JSON
     *   2. `CELL_REGISTRY_FILE`  — path to a mounted JSON file
     * Throws if neither is set.
     */
    static fromEnv(env: NodeJS.ProcessEnv = process.env): StaticShardRegistry {
        if (env.CELL_REGISTRY_JSON && env.CELL_REGISTRY_JSON.trim() !== '') {
            return StaticShardRegistry.fromJson(env.CELL_REGISTRY_JSON);
        }
        if (env.CELL_REGISTRY_FILE && env.CELL_REGISTRY_FILE.trim() !== '') {
            return StaticShardRegistry.fromFile(env.CELL_REGISTRY_FILE);
        }
        throw new ShardRegistryError(
            'no shard registry configured: set CELL_REGISTRY_JSON or CELL_REGISTRY_FILE',
        );
    }

    listCells(): CellDescriptor[] {
        return this.cells.map((c) => ({ ...c }));
    }

    listRoutableCells(): CellDescriptor[] {
        return this.cells.filter((c) => c.drainStatus === 'active').map((c) => ({ ...c }));
    }

    getCell(cellId: string): CellDescriptor | undefined {
        const found = this.byId.get(cellId);
        return found ? { ...found } : undefined;
    }
}
