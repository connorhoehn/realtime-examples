const { EventEmitter } = require('events');
const MessageRouter = require('../src/core/message-router');
const { RoomOwnershipService } = require('../src/services/room-ownership-service');
const logger = { debug() {}, info() {}, warn() {}, error() {} };
let router, service;
let priorFlag;
beforeEach(() => { priorFlag = process.env.WSG_ENABLE_OWNERSHIP_ROUTING; process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true'; });
afterEach(async () => {
    await router?.cleanup(); service?.detach();
    if (priorFlag === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = priorFlag;
});
function fixture({ size = 1, remote = false, claimError = false } = {}) {
    const scope = Object.assign(new EventEmitter(), {
        getEntity: jest.fn(() => remote ? { ownerNodeId: 'remote' } : null), isLocal: () => false,
        claim: jest.fn(async () => { if (claimError) throw Error('claim failed'); return { resourceId: 'doc:one' }; }),
    });
    service = new RoomOwnershipService({ scope, nodeId: 'local', expectedClusterSize: size, logger });
    const nodes = { nodeId: 'local', subscribeClientToChannel: jest.fn(), unsubscribeClientFromChannel: jest.fn(),
        unregisterClient: jest.fn(), getClientsForChannel: () => new Set() };
    router = new MessageRouter(nodes, null, null, logger);
    router.attachRoomOwnership(service);
    for (const id of ['a', 'b']) router.localClients.set(id, { channels: new Set(), metadata: {}, ws: { readyState: 3 } });
    return { scope, nodes };
}
test('normal document admission claims once before joining and reuses its local owner', async () => {
    const { scope, nodes } = fixture();
    await Promise.all([router.subscribeToChannel('a', 'doc:one'), router.subscribeToChannel('b', 'doc:one')]);
    expect(scope.claim).toHaveBeenCalledTimes(1);
    expect(service.getOwner('doc:one')).toEqual({ ownerId: 'local', isLocal: true });
    expect(nodes.subscribeClientToChannel).toHaveBeenCalledTimes(2);
});
test.each([{ remote: true }, { claimError: true }, { size: 2 }])('unavailable local owner does not join: %j', async opts => {
    const { scope, nodes } = fixture(opts);
    await expect(router.subscribeToChannel('a', 'doc:one')).rejects.toThrow(/owner|claim/i);
    expect(nodes.subscribeClientToChannel).not.toHaveBeenCalled();
    expect(router.localClients.get('a').channels.size).toBe(0);
    if (!opts.claimError) expect(scope.claim).not.toHaveBeenCalled();
});
test('denied channel policy never claims ownership', async () => {
    const { scope } = fixture();
    router.getChannelConfig = () => ({ enabled: false });
    expect(await router.subscribeToChannel('a', 'doc:one')).toBe(false);
    expect(scope.claim).not.toHaveBeenCalled();
});
test('an explicit opt-out preserves the single-gateway profile', async () => {
    const { scope } = fixture();
    process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
    expect(await router.subscribeToChannel('a', 'doc:one')).toBe(true);
    expect(scope.claim).not.toHaveBeenCalled();
});
test('failed claims can be retried without clearing the document admission gate', async () => {
    const { scope, nodes } = fixture({ claimError: true });
    await expect(router.subscribeToChannel('a', 'doc:one')).rejects.toThrow('claim failed');
    scope.claim.mockResolvedValue({ resourceId: 'doc:one' });
    expect(await router.subscribeToChannel('a', 'doc:one')).toBe(true);
    expect(nodes.subscribeClientToChannel).toHaveBeenCalledTimes(1);
});
test.each(['disconnect', 'revocation'])('%s during a pending claim cannot admit the client', async reason => {
    const { scope, nodes } = fixture();
    let finish;
    scope.claim.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const join = router.subscribeToChannel('a', 'doc:one');
    if (reason === 'disconnect') router.localClients.delete('a');
    else router.getChannelConfig = () => ({ enabled: false });
    finish({ resourceId: 'doc:one' });
    expect(await join).toBe(false);
    expect(nodes.subscribeClientToChannel).not.toHaveBeenCalled();
});
test.each([null, { isEnabled: () => false }])('pending/failed ownership bootstrap rejects document admission: %j', async unavailable => {
    const { nodes } = fixture();
    router._roomOwnershipService = unavailable;
    router._roomOwnershipServiceCached = null;
    await expect(router.subscribeToChannel('a', 'doc:one')).rejects.toThrow('not ready');
    expect(nodes.subscribeClientToChannel).not.toHaveBeenCalled();
});
