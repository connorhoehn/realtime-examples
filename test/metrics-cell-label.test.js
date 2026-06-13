// test/metrics-cell-label.test.js
//
// Cell-architecture Phase 1 — CELL_ID consumption in the Prometheus metrics
// layer (src/observability/metrics.ts). The module reads process.env.CELL_ID
// ONCE at require-time and, when non-empty, attaches it as a CONSTANT `cell`
// label on every gateway metric (mirroring how `node_id` is attached). When
// CELL_ID is empty/unset the label is OMITTED so single-cell output stays
// byte-identical to the pre-cell shape.
//
// Because the label is baked at module init, each block sets/clears CELL_ID
// and uses jest.resetModules() to get a fresh registry under that env.

const ORIGINAL_CELL_ID = process.env.CELL_ID;

afterEach(() => {
    if (ORIGINAL_CELL_ID === undefined) delete process.env.CELL_ID;
    else process.env.CELL_ID = ORIGINAL_CELL_ID;
    jest.resetModules();
});

describe('metrics — CELL_ID set → `cell` constant label present', () => {
    let metrics;
    beforeEach(() => {
        jest.resetModules();
        process.env.CELL_ID = 'cell-a';
        metrics = require('../src/observability/metrics');
    });

    test('CELL_ID export reflects the env value', () => {
        expect(metrics.CELL_ID).toBe('cell-a');
    });

    test('BASE_LABELS carries cell alongside service + node_id', () => {
        expect(metrics.BASE_LABELS.cell).toBe('cell-a');
        expect(metrics.BASE_LABELS.service).toBeDefined();
        expect(metrics.BASE_LABELS.node_id).toBeDefined();
    });

    test('Prometheus output stamps cell="cell-a" on gateway metrics', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/cell="cell-a"/);
        // The cell label coexists with node_id (it is a constant label, not a
        // replacement) — assert a real series carries both.
        expect(text).toMatch(/wsg_active_connections\{[^}]*cell="cell-a"[^}]*\}/);
        expect(text).toMatch(/wsg_active_connections\{[^}]*node_id=/);
    });
});

describe('metrics — CELL_ID whitespace is trimmed', () => {
    test('"  cell-b  " resolves to cell-b', () => {
        jest.resetModules();
        process.env.CELL_ID = '  cell-b  ';
        const metrics = require('../src/observability/metrics');
        expect(metrics.CELL_ID).toBe('cell-b');
        expect(metrics.BASE_LABELS.cell).toBe('cell-b');
    });
});

describe('metrics — CELL_ID unset → NO cell label (byte-identical)', () => {
    let metrics;
    beforeEach(() => {
        jest.resetModules();
        delete process.env.CELL_ID;
        metrics = require('../src/observability/metrics');
    });

    test('CELL_ID export is the empty string', () => {
        expect(metrics.CELL_ID).toBe('');
    });

    test('BASE_LABELS has no cell key', () => {
        expect('cell' in metrics.BASE_LABELS).toBe(false);
    });

    test('Prometheus output contains no `cell=` label', () => {
        const text = metrics.renderPrometheusText();
        expect(text).not.toMatch(/\bcell=/);
    });
});

describe('metrics — CELL_ID empty string → treated as unset', () => {
    test('empty env yields no cell label', () => {
        jest.resetModules();
        process.env.CELL_ID = '';
        const metrics = require('../src/observability/metrics');
        expect(metrics.CELL_ID).toBe('');
        expect('cell' in metrics.BASE_LABELS).toBe(false);
        expect(metrics.renderPrometheusText()).not.toMatch(/\bcell=/);
    });
});
