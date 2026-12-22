// Two pods, one shared store: which tenant a room or DM channel belongs to.

const LUA_ARGS = (store) => ({
    eval: jest.fn(async (_script, { keys: [key], arguments: [org] }) => {
        if (!store.has(key) && org) store.set(key, org);
        return store.get(key) ?? null;
    }),
});
const user = (orgId, extra = {}) => ({ userId: `u-${orgId}`, orgId, channels: ['room:planning'], isAdmin: false, ...extra });

function pod(redis) {
    let mod;
    jest.isolateModules(() => {
        const authz = require('../src/middleware/authz-middleware');
        const tenants = require('../src/middleware/channel-tenant-store');
        tenants.setChannelTenantStore(redis);
        mod = { ...authz, ...tenants };
    });
    mod.join = async (ctx, channel) => {
        await mod.preauthorizeTenantChannels(ctx, [channel]);
        try { return mod.checkChannelPermission(ctx, channel); } catch { return false; }
    };
    return mod;
}

test('a room bound on one pod is closed to another tenant on every pod and after a restart', async () => {
    const redis = LUA_ARGS(new Map());
    expect(await pod(redis).join(user('a'), 'room:planning')).toBe(true);
    const other = pod(redis);
    expect(await other.join(user('b', { isAdmin: true }), 'room:planning')).toBe(false);
    expect(await other.join(user('a'), 'room:planning')).toBe(true);
});

test('two pods admitting two tenants at once agree on one', async () => {
    const redis = LUA_ARGS(new Map());
    const results = await Promise.all([
        pod(redis).join(user('a', { isAdmin: true }), 'chat:dm:x'),
        pod(redis).join(user('b', { isAdmin: true }), 'chat:dm:x'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
});

test('someone the gate refuses does not claim the room', async () => {
    const store = new Map();
    const p = pod(LUA_ARGS(store));
    expect(await p.join(user('b', { channels: [] }), 'room:planning')).toBe(false);
    expect(store.size).toBe(0);
});

test('without Redis, or while it fails, the local binding decides', async () => {
    for (const redis of [null, { eval: async () => { throw new Error('down'); } }]) {
        const p = pod(redis);
        expect(await p.join(user('a'), 'room:planning')).toBe(true);
        expect(await p.join(user('b'), 'room:planning')).toBe(false);
    }
});

test('finds the channels a frame names, and nothing in message text', () => {
    const { tenantChannelsOf } = pod(null);
    expect(tenantChannelsOf('chat', { channel: 'room:a', message: 'room:b' })).toEqual(['room:a']);
    expect(tenantChannelsOf('cursor', { channel: 'cursor:room:a' })).toEqual(['room:a']);
    expect(tenantChannelsOf('room', { slug: 'a' })).toEqual(['room:a']);
    expect(tenantChannelsOf('call', { payload: { lobbyName: 'room:a' } })).toEqual(['room:a']);
    expect(tenantChannelsOf('chat', { channel: 'chat:general' })).toEqual([]);
});
