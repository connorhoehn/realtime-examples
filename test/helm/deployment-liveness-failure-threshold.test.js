// test/helm/deployment-liveness-failure-threshold.test.js
//
// EKS finding #18 — helm template renders the gateway Deployment with the new
// liveness failureThreshold so a transient saturation spike does NOT trip the
// cascade by getting the pod SIGTERM-killed, while a genuinely-dead process
// still gets reaped (~5×15s ≈ 75s).
//
// Skips gracefully if the `helm` binary is not on PATH (CI image without it).

'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

const CHART_DIR = path.resolve(__dirname, '../../k8s/helm/websocket-gateway');

function helmAvailable() {
    try {
        execFileSync('helm', ['version', '--short'], { stdio: 'ignore' });
        return true;
    } catch (_) {
        return false;
    }
}

function renderGatewayDeployment() {
    return execFileSync(
        'helm',
        ['template', 'wsg', CHART_DIR, '--show-only', 'templates/deployment-gateway.yaml'],
        { encoding: 'utf8' },
    );
}

const maybe = helmAvailable() ? describe : describe.skip;

maybe('helm gateway Deployment — liveness failureThreshold (EKS #18)', () => {
    let rendered;
    beforeAll(() => { rendered = renderGatewayDeployment(); });

    test('renders without error', () => {
        expect(rendered).toContain('kind: Deployment');
    });

    test('liveness probe is the process-only /livez path (saturation never kills via liveness)', () => {
        const livenessBlock = rendered.slice(rendered.indexOf('livenessProbe:'));
        expect(livenessBlock).toMatch(/path:\s*\/livez/);
    });

    test('liveness failureThreshold defaults to 5 (transient-saturation tolerance)', () => {
        const livenessBlock = rendered.slice(
            rendered.indexOf('livenessProbe:'),
            rendered.indexOf('readinessProbe:'),
        );
        expect(livenessBlock).toMatch(/failureThreshold:\s*5/);
        // timeout stays 3 — so the kill math is ~5×15s ≈ 75s for a dead process.
        expect(livenessBlock).toMatch(/timeoutSeconds:\s*3/);
        expect(livenessBlock).toMatch(/periodSeconds:\s*15/);
    });
});
