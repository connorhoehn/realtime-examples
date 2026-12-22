// test/helm/production-overlay-placeholders.test.js
//
// Section 9 decision 10 (2026-11-07): the production overlays render, and each
// gateway ConfigMap carries COGNITO_CLIENT_ID / ALLOWED_ORIGINS placeholders
// (REPLACE_ME) the gateway refuses to start with, plus TRUSTED_PROXY_HOPS "1".
// values-multinode.yaml is the local/colima overlay: no placeholders, and the
// explicit dev mode the gateway's startup guards accept.
//
// Skips gracefully if the `helm` binary is not on PATH (CI image without it).

'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

const CHART_DIR = path.resolve(__dirname, '../../k8s/helm/realtime-examples');
const values = (name) => path.join(CHART_DIR, name);

function helmAvailable() {
    try {
        execFileSync('helm', ['version', '--short'], { stdio: 'ignore' });
        return true;
    } catch (_) {
        return false;
    }
}

function renderConfigMap(files) {
    const args = ['template', 'wsg', CHART_DIR, '--show-only', 'templates/configmap.yaml'];
    for (const f of files) args.push('-f', values(f));
    return execFileSync('helm', args, { encoding: 'utf8' });
}

// Each overlay with the files it is documented to stack on.
const OVERLAYS = {
    'values-eks-discovery.yaml': ['values.yaml', 'values-eks-discovery.yaml'],
    'values-eks-shape2.yaml': ['values.yaml', 'values-eks-shape2.yaml'],
    'values-cell-a.yaml': ['values.yaml', 'values-eks-shape2.yaml', 'values-cell-a.yaml'],
    'values-cell-b.yaml': ['values.yaml', 'values-eks-shape2.yaml', 'values-cell-b.yaml'],
    'values-production.yaml': ['values.yaml', 'values-production.yaml'],
};

const maybe = helmAvailable() ? describe : describe.skip;

maybe('production overlays carry placeholders that fail loudly', () => {
    test.each(Object.entries(OVERLAYS))('%s renders with the placeholders', (_name, files) => {
        const rendered = renderConfigMap(files);
        expect(rendered).toMatch(/^\s*COGNITO_CLIENT_ID: "REPLACE_ME"$/m);
        expect(rendered).toMatch(/^\s*ALLOWED_ORIGINS: "https:\/\/REPLACE_ME"$/m);
        expect(rendered).toMatch(/^\s*TRUSTED_PROXY_HOPS: "1"$/m);
    });

    test('the EKS overlays run real auth, so their user pool is a placeholder too', () => {
        for (const name of ['values-eks-discovery.yaml', 'values-eks-shape2.yaml']) {
            const rendered = renderConfigMap(OVERLAYS[name]);
            expect(rendered).toMatch(/^\s*SKIP_AUTH: "false"$/m);
            expect(rendered).toMatch(/^\s*COGNITO_USER_POOL_ID: "REPLACE_ME"$/m);
        }
    });

    test('values-multinode.yaml starts locally out of the box', () => {
        const rendered = renderConfigMap(['values.yaml', 'values-multinode.yaml']);
        expect(rendered).not.toMatch(/REPLACE_ME/);
        // The gateway env as the ConfigMap hands it over (flat `KEY: "value"` lines).
        const env = {};
        for (const m of rendered.matchAll(/^ {2}([A-Z][A-Z0-9_]*): "?([^"\n]*)"?$/gm)) env[m[1]] = m[2];
        expect(env).toMatchObject({
            NODE_ENV: 'development',
            SKIP_AUTH: 'true',
            INSECURE_DEV_MODE: 'true',
            INSECURE_DEV_MODE_ALLOW_NETWORK_BIND: 'true',
        });
        const { skipAuthStartupDenial } = require('../../src/middleware/skip-auth-guard');
        const { placeholderEnvDenial } = require('../../src/config/placeholder-env');
        expect(skipAuthStartupDenial(env)).toBeNull();
        expect(placeholderEnvDenial(env)).toBeNull();
    });

    test('the chart defaults and the Tilt overlay carry no placeholder', () => {
        expect(renderConfigMap(['values.yaml'])).not.toMatch(/REPLACE_ME/);
        expect(renderConfigMap(['values.yaml', 'values-tilt-dev.yaml'])).not.toMatch(/REPLACE_ME/);
    });
});

maybe('generic channel subscribe', () => {
    test.each(Object.entries(OVERLAYS))('%s leaves the subscribe service on', (_name, files) => {
        const services = /ENABLED_SERVICES: "?([^"\n]+)"?/.exec(renderConfigMap(files))[1].split(',');
        expect(services).toContain('subscribe');
    });
});
