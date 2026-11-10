// The hooks realtime-modules 0.147 requires of NotificationService: own inbox only,
// and nothing owned by another organisation.
import { NotificationService } from '../../../src/realtime-fanout/notification';
import {
    createNotificationAuthorize,
    createNotificationAdmit,
} from '../../../src/realtime-fanout/notification/access';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function makeRouter(users: Record<string, { userId: string; orgId?: string | null }>) {
    return {
        getClientData: (clientId: string) => (users[clientId] ? { userContext: users[clientId] } : null),
        getUserIdForClient: (clientId: string) => users[clientId]?.userId ?? null,
        getClientsByUserId: async (ids: string[]) =>
            Object.entries(users).filter(([, u]) => ids.includes(u.userId)).map(([clientId, u]) => ({ clientId, userId: u.userId })),
        sendToClient: jest.fn(),
    };
}

describe('notification authorize', () => {
    const router = makeRouter({ c1: { userId: 'u1', orgId: 'acme' }, anon: { userId: '' } });
    const authorize = createNotificationAuthorize(router);
    it('admits the inbox actions for an authenticated connection', () => {
        for (const a of ['markRead', 'markAllRead', 'getHistory']) expect(authorize('c1', a)).toBe(true);
    });
    it('refuses unknown actions, unauthenticated and unknown connections', () => {
        expect(authorize('c1', 'purge')).toBe(false);
        expect(authorize('anon', 'markRead')).toBe(false);
        expect(authorize('nobody', 'markRead')).toBe(false);
    });
});

describe('notification admit', () => {
    const router = makeRouter({
        a: { userId: 'u-acme', orgId: 'acme' },
        g: { userId: 'u-globex', orgId: 'globex' },
        n: { userId: 'u-none', orgId: null },
    });
    const admit = createNotificationAdmit(router);
    const rec = (channel?: string) => ({ id: 'n1', type: 'info', title: 't', timestamp: 'x', ...(channel ? { channel } : {}) }) as any;

    it('admits a record that names no tenant channel', async () => {
        expect(await admit('u-acme', rec())).toBe(true);
        expect(await admit('u-acme', rec('chat:dm:a:b'))).toBe(true);
    });
    it('admits an own-organisation channel and withholds another organisation\'s', async () => {
        expect(await admit('u-acme', rec('org:acme:activity'))).toBe(true);
        expect(await admit('u-acme', rec('org:globex:activity'))).toBe(false);
        expect(await admit('u-globex', rec('org:acme:activity'))).toBe(false);
    });
    it('withholds an org-owned record from an org-less user and from one with no connection here', async () => {
        const prev = process.env.SKIP_AUTH;
        delete process.env.SKIP_AUTH;
        try {
            expect(await admit('u-none', rec('org:acme:activity'))).toBe(false);
        } finally {
            if (prev !== undefined) process.env.SKIP_AUTH = prev;
        }
        expect(await admit('u-offline', rec('org:acme:activity'))).toBe(false);
    });
});

describe('NotificationService with the gateway hooks', () => {
    it('constructs without insecureAllowAll and withholds another organisation\'s record', async () => {
        const router = makeRouter({ a: { userId: 'u-acme', orgId: 'acme' } });
        const svc = new NotificationService({
            messageRouter: router as any,
            logger: quiet,
            redisClient: null,
            authorize: createNotificationAuthorize(router),
            admit: createNotificationAdmit(router),
        });
        const ok = await svc.notifyUser('u-acme', { type: 'info', title: 'own', channel: 'org:acme:activity' } as any);
        const other = await svc.notifyUser('u-acme', { type: 'info', title: 'other', channel: 'org:globex:activity' } as any);
        expect(ok.delivered).toBe(1);
        expect(other.delivered).toBe(0);
    });
});
