// Security review 2026-11-07, package 17: SKIP_AUTH was refused only when
// NODE_ENV=production, so a deployment that never set NODE_ENV (the Fargate
// task, the EKS overlays) ran with `?userId=` impersonation and every socket
// an admin. It now needs INSECURE_DEV_MODE=true and a loopback bind, and
// NODE_ENV no longer decides anything.

import { skipAuthStartupDenial, isLoopbackHost, assertSkipAuthAllowed } from '../src/middleware/skip-auth-guard';

jest.mock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: jest.fn() })));

describe('SKIP_AUTH startup guard', () => {
    it('SKIP_AUTH=true with NODE_ENV unset and no dev flag refuses to start', () => {
        const env = { SKIP_AUTH: 'true' };
        expect(skipAuthStartupDenial(env)).toMatch(/INSECURE_DEV_MODE/);
        expect(() => assertSkipAuthAllowed(env)).toThrow(/SKIP_AUTH/);
    });

    it('the gateway itself refuses to construct its auth layer', () => {
        const saved = { ...process.env };
        try {
            process.env.COGNITO_REGION = 'us-east-1';
            process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
            process.env.SKIP_AUTH = 'true';
            delete process.env.NODE_ENV;
            delete process.env.INSECURE_DEV_MODE;
            delete process.env.BIND_HOST;
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const AuthMiddleware = require('../src/middleware/auth-middleware');
            const logger = { info() {}, warn() {}, error() {}, debug() {} };
            expect(() => new AuthMiddleware(logger)).toThrow(/SKIP_AUTH/);
            process.env.INSECURE_DEV_MODE = 'true';
            process.env.BIND_HOST = '127.0.0.1';
            expect(() => new AuthMiddleware(logger)).not.toThrow();
        } finally {
            process.env = saved;
        }
    });

    it('NODE_ENV does not unlock it: development without the flag is still refused', () => {
        expect(skipAuthStartupDenial({ SKIP_AUTH: 'true', NODE_ENV: 'development', BIND_HOST: '127.0.0.1' })).not.toBeNull();
    });

    it('the dev flag needs a loopback bind', () => {
        const dev = { SKIP_AUTH: 'true', INSECURE_DEV_MODE: 'true' };
        expect(skipAuthStartupDenial(dev)).toMatch(/loopback/);
        expect(skipAuthStartupDenial({ ...dev, BIND_HOST: '0.0.0.0' })).toMatch(/loopback/);
        expect(skipAuthStartupDenial({ ...dev, BIND_HOST: '127.0.0.1' })).toBeNull();
        expect(skipAuthStartupDenial({ ...dev, BIND_HOST: '::1' })).toBeNull();
        // HOST is not a bind address (shells and platforms set it to a hostname)
        expect(skipAuthStartupDenial({ ...dev, HOST: '127.0.0.1' })).toMatch(/loopback/);
    });

    it('production refuses SKIP_AUTH even with every dev flag', () => {
        expect(skipAuthStartupDenial({
            SKIP_AUTH: 'true', INSECURE_DEV_MODE: 'true', BIND_HOST: '127.0.0.1', NODE_ENV: 'production',
        })).toMatch(/production/);
    });

    it('a container dev stack may bind the pod network only with a second explicit flag', () => {
        const dev = { SKIP_AUTH: 'true', INSECURE_DEV_MODE: 'true', BIND_HOST: '0.0.0.0' };
        expect(skipAuthStartupDenial({ ...dev, INSECURE_DEV_MODE_ALLOW_NETWORK_BIND: 'true' })).toBeNull();
        expect(skipAuthStartupDenial({ SKIP_AUTH: 'true', INSECURE_DEV_MODE_ALLOW_NETWORK_BIND: 'true' })).toMatch(/INSECURE_DEV_MODE/);
    });

    it('SKIP_AUTH off is always allowed', () => {
        expect(skipAuthStartupDenial({})).toBeNull();
        expect(skipAuthStartupDenial({ SKIP_AUTH: 'false', NODE_ENV: 'production' })).toBeNull();
    });

    it('loopback hosts', () => {
        for (const h of ['127.0.0.1', '127.1.2.3', '::1', 'localhost', '[::1]']) expect(isLoopbackHost(h)).toBe(true);
        for (const h of ['0.0.0.0', '::', '', undefined, '10.0.0.4', 'example.com']) expect(isLoopbackHost(h)).toBe(false);
    });
});
