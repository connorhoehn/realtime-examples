// test/org-claim-parity.test.js
//
// Drift guard (GAP B.1): the gateway's ORG_CLAIM_KEYS (src/utils/org-claim.ts)
// MUST stay byte-identical to the cell-router's (cell-router/src/shard-key.ts).
// They are separate npm packages so they can't share an import; if they drift,
// a token routes to cell-X but authorizes as org-less → cross-tenant split-brain.

const fs = require('fs');
const path = require('path');
const { ORG_CLAIM_KEYS } = require('../src/utils/org-claim');

/** Extract the ORG_CLAIM_KEYS = [...] string-literal array from a source file. */
function extractKeys(file) {
    const src = fs.readFileSync(file, 'utf8');
    const m = src.match(/ORG_CLAIM_KEYS\s*=\s*\[([^\]]*)\]/);
    if (!m) throw new Error(`ORG_CLAIM_KEYS not found in ${file}`);
    return m[1]
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
}

describe('ORG_CLAIM_KEYS parity (gateway <-> cell-router)', () => {
    test('gateway util keys match the cell-router shard-key keys exactly', () => {
        const routerKeys = extractKeys(
            path.join(__dirname, '..', 'cell-router', 'src', 'shard-key.ts'),
        );
        expect([...ORG_CLAIM_KEYS]).toEqual(routerKeys);
    });

    test('the list is non-empty and includes the canonical Cognito claim', () => {
        expect(ORG_CLAIM_KEYS.length).toBeGreaterThan(0);
        expect(ORG_CLAIM_KEYS).toContain('custom:orgId');
    });
});
