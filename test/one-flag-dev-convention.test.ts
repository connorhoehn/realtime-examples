// One-flag dev convention: INSECURE_DEV_MODE=true (NODE_ENV not production) is
// the only thing that may open a security default. Each shortcut counts only
// together with it; a shortcut set without it refuses to boot.

import {
    insecureDevMode, skipAuthEnabled, serviceAuthDevOpen, skipAuthStartupDenial, assertSkipAuthAllowed,
} from '../src/middleware/skip-auth-guard';
import { resolveOriginPolicy, isOriginAllowed } from '../src/middleware/edge-policy';
import { queryResumeAllowed } from '../src/middleware/reconnection-handler';
import { mayObservePipelineFirehose } from '../src/pipeline-bridge/pipeline-scope';
import { activityFeedChannel } from '../src/realtime-fanout/activity/activity-feed';
import { webhookSecretMode } from '../src/realtime-fanout/raw-channel-guards';

const DEV = { INSECURE_DEV_MODE: 'true' };
const LOOP = { ...DEV, BIND_HOST: '127.0.0.1' };

describe('helpers', () => {
    it('insecureDevMode needs the flag and a non-production NODE_ENV', () => {
        expect(insecureDevMode({})).toBe(false);
        expect(insecureDevMode(DEV)).toBe(true);
        expect(insecureDevMode({ ...DEV, NODE_ENV: 'production' })).toBe(false);
    });
    it('skipAuthEnabled and serviceAuthDevOpen need both', () => {
        expect(skipAuthEnabled({ SKIP_AUTH: 'true' })).toBe(false);
        expect(skipAuthEnabled({ ...DEV, SKIP_AUTH: 'true' })).toBe(true);
        expect(skipAuthEnabled({ ...DEV, SKIP_AUTH: 'false' })).toBe(false);
        expect(serviceAuthDevOpen({ SERVICE_AUTH_DEV_OPEN: 'true' })).toBe(false);
        expect(serviceAuthDevOpen({ ...DEV, SERVICE_AUTH_DEV_OPEN: 'true' })).toBe(true);
        expect(serviceAuthDevOpen({ ...DEV, SERVICE_AUTH_DEV_OPEN: 'true', NODE_ENV: 'production' })).toBe(false);
    });
});

describe('startup denial for the other shortcuts', () => {
    it.each([
        ['SERVICE_AUTH_DEV_OPEN', { SERVICE_AUTH_DEV_OPEN: 'true' }],
        ['WSG_ORG_GATE_ENFORCE', { WSG_ORG_GATE_ENFORCE: 'false' }],
        ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: 'https://a.example,*' }],
        ['WSG_ACCEPT_QUERY_SESSION_TOKEN', { WSG_ACCEPT_QUERY_SESSION_TOKEN: 'true' }],
    ])('%s without INSECURE_DEV_MODE refuses to boot, naming variable and flag', (name, env) => {
        const denial = skipAuthStartupDenial(env);
        expect(denial).toContain(name);
        expect(denial).toContain('INSECURE_DEV_MODE=true');
        expect(() => assertSkipAuthAllowed(env)).toThrow(name);
        expect(skipAuthStartupDenial({ ...env, ...DEV })).toBeNull();
        expect(skipAuthStartupDenial({ ...env, ...DEV, NODE_ENV: 'production' })).toMatch(/production/);
    });
    it('closing values never trip the gate', () => {
        expect(skipAuthStartupDenial({ WSG_ORG_GATE_ENFORCE: 'true', ALLOWED_ORIGINS: 'https://a.example', SERVICE_AUTH_DEV_OPEN: 'false' })).toBeNull();
    });
    it('SKIP_AUTH keeps its loopback rule', () => {
        expect(skipAuthStartupDenial({ ...DEV, SKIP_AUTH: 'true' })).toMatch(/loopback/);
        expect(skipAuthStartupDenial({ ...LOOP, SKIP_AUTH: 'true' })).toBeNull();
    });
});

describe('sites ignore the shortcut without the flag', () => {
    it('edge-policy: * and the localhost fallback only under the flag', () => {
        const star = resolveOriginPolicy({ ALLOWED_ORIGINS: '*' });
        expect(isOriginAllowed('https://evil.example', star)).toBe(false);
        const empty = resolveOriginPolicy({});
        expect(isOriginAllowed('http://localhost:5173', empty)).toBe(false);
        expect(isOriginAllowed('http://localhost:5173', resolveOriginPolicy(DEV))).toBe(true);
        expect(isOriginAllowed('https://x.example', resolveOriginPolicy({ ...DEV, ALLOWED_ORIGINS: '*' }))).toBe(true);
    });
    it('reconnection: ?sessionToken= needs the flag', () => {
        expect(queryResumeAllowed({ WSG_ACCEPT_QUERY_SESSION_TOKEN: 'true' })).toBe(false);
        expect(queryResumeAllowed({ ...DEV, WSG_ACCEPT_QUERY_SESSION_TOKEN: 'true' })).toBe(true);
    });
    it('activity feed: SKIP_AUTH alone keeps the personal feed', () => {
        expect(activityFeedChannel({ userId: 'u1', orgId: null }, { SKIP_AUTH: 'true' })).toBe('activity:viewer:u1');
    });
    it('pipeline firehose: a verified admin only when SKIP_AUTH is not effective', () => {
        const prev = { ...process.env };
        try {
            process.env.SKIP_AUTH = 'true';
            delete process.env.INSECURE_DEV_MODE;
            expect(mayObservePipelineFirehose({ isAdmin: true } as any)).toBe(true);
            process.env.INSECURE_DEV_MODE = 'true';
            expect(mayObservePipelineFirehose({ isAdmin: true } as any)).toBe(false);
        } finally {
            process.env.SKIP_AUTH = prev.SKIP_AUTH as any; if (prev.SKIP_AUTH === undefined) delete process.env.SKIP_AUTH;
            process.env.INSECURE_DEV_MODE = prev.INSECURE_DEV_MODE as any;
        }
    });
    it('webhook secret mode: dev-open needs the flag', () => {
        expect(webhookSecretMode({ SKIP_AUTH: 'true' })).toBe('refuse');
        expect(webhookSecretMode({ ...DEV, SKIP_AUTH: 'true' })).toBe('dev-open');
    });
});
