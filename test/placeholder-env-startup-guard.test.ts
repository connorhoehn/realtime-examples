// test/placeholder-env-startup-guard.test.ts
//
// The gateway refuses to start while any environment value still contains a
// Helm overlay's REPLACE_ME placeholder, and names the variable
// (aws-agentcore next-steps section 9, decision 10).

import {
    ENV_PLACEHOLDER,
    assertNoPlaceholderEnv,
    placeholderEnvDenial,
    placeholderEnvVars,
} from '../src/config/placeholder-env';

describe('REPLACE_ME startup check', () => {
    test('a clean environment starts', () => {
        expect(placeholderEnvDenial({ COGNITO_CLIENT_ID: 'abc123', ALLOWED_ORIGINS: 'https://app.example.com' })).toBeNull();
        expect(() => assertNoPlaceholderEnv({ TRUSTED_PROXY_HOPS: '1' })).not.toThrow();
    });

    test('a placeholder refuses to start and names the variable', () => {
        expect(() => assertNoPlaceholderEnv({ COGNITO_CLIENT_ID: 'REPLACE_ME', LOG_LEVEL: 'info' }))
            .toThrow(/Refusing to start: COGNITO_CLIENT_ID still holds the placeholder "REPLACE_ME"/);
    });

    test('a placeholder inside a value counts, and every offending variable is named', () => {
        const env = { ALLOWED_ORIGINS: 'https://REPLACE_ME', COGNITO_CLIENT_ID: 'REPLACE_ME', COGNITO_USER_POOL_ID: 'us-east-1_real' };
        expect(placeholderEnvVars(env)).toEqual(['ALLOWED_ORIGINS', 'COGNITO_CLIENT_ID']);
        const denial = placeholderEnvDenial(env)!;
        expect(denial).toContain('ALLOWED_ORIGINS, COGNITO_CLIENT_ID still hold');
        expect(denial).toContain('values-');
    });

    test('the image tag sentinel and lookalikes are not placeholders', () => {
        expect(placeholderEnvVars({ TAG: 'REPLACED_AT_INSTALL', X: 'replace_me', Y: undefined })).toEqual([]);
        expect(ENV_PLACEHOLDER).toBe('REPLACE_ME');
    });

    test('the gateway constructor runs the check before anything else', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const src = require('fs').readFileSync(require('path').join(__dirname, '../src/server.ts'), 'utf8') as string;
        const ctor = src.slice(src.indexOf('    constructor() {'));
        const check = ctor.indexOf('placeholderEnvDenial(process.env)');
        expect(check).toBeGreaterThan(0);
        expect(check).toBeLessThan(ctor.indexOf('COGNITO_REGION'));
        expect(check).toBeLessThan(ctor.indexOf('new AuthMiddleware'));
    });
});
