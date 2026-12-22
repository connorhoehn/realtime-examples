import { randomUUID } from 'node:crypto';
import { resolve as resolvePath } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { PutItemCommand } from '@aws-sdk/client-dynamodb';
import express from 'express';
import { signEnvelope, SERVICE_AUTH_HEADER } from '@connorhoehn/service-runtime';
import { WorkGraphSubscriptionService } from '../../src/work-graph/subscriptionService';
import { PlatformWorkGraphClient } from '../../src/work-graph/platformClient';
import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import { GatewayWorkGraphSourcePublisher } from '../../src/work-graph/sourcePublisher';
import { DdbWorkGraphSourceOutbox } from '../../src/work-graph/sourceOutbox';

/** A file in a repository checked out next to this one. */
const sibling = (path: string) => resolvePath(__dirname, '../../..', path);

const realDescribe = process.env.WORK_GRAPH_REAL_HTTP === 'true' ? describe : describe.skip;
const SECRET = 'active-now-integration-secret-at-least-32-bytes';
const TEST_SUFFIX = randomUUID().replace(/-/g, '');

function token(sub: string, orgId: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub, org_id: orgId })}.`;
}

async function json(base: string, path: string, init: RequestInit = {}, identity?: { sub: string; org: string }) {
  const headers = new Headers(init.headers);
  if (identity) headers.set('authorization', `Bearer ${token(identity.sub, identity.org)}`);
  if (init.body) headers.set('content-type', 'application/json');
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const body = await response.json().catch(() => null);
  return { response, body };
}

realDescribe('Active now real HTTP/WS privacy integration', () => {
  jest.setTimeout(45_000);
  let server: Server;
  let computeServer: Server;
  let base: string;
  let isolatedDdb: { send(command: unknown): Promise<any> };
  let stopComputeProducer: (() => void) | undefined;

  beforeAll(async () => {
    process.env.SKIP_AUTH = 'true';
    process.env.ACTIVE_NOW_WORK_GRAPH_ENABLED = 'true';
    process.env.LOCAL_DDB_ENDPOINT = process.env.LOCAL_DDB_ENDPOINT || 'http://127.0.0.1:18000';
    process.env.DDB_TABLE_PREFIX = process.env.DDB_TABLE_PREFIX || 'active_now_';
    process.env.AWS_REGION = 'us-east-1';
    process.env.SERVICE_AUTH_SECRET = SECRET;
    process.env.WORK_GRAPH_CURSOR_SECRET = SECRET;
    process.env.WORK_GRAPH_GATEWAY_SERVICE_ID = 'realtime-examples';
    process.env.WORK_GRAPH_SERVICE_AUTH_SECRET = SECRET;
    process.env.WORK_GRAPH_ORGANIZATION_ID = `org-${TEST_SUFFIX}`;
    process.env.MOCK_AGENTCORE = 'true';
    process.env.MOCK_AURORA = 'true';

    const computeApp = express();
    computeApp.use(express.json());
    const computeRoute = await import(sibling('agent-portal/middleware/dist/routes/internal-work-graph-compute.js'));
    computeApp.use('/internal/work-graph/compute-capabilities', computeRoute.internalWorkGraphComputeRouter);
    computeServer = await new Promise<Server>((resolve) => {
      const listening = computeApp.listen(0, '127.0.0.1', () => resolve(listening));
    });
    process.env.WORK_GRAPH_COMPUTE_SOURCE_URL = `http://127.0.0.1:${(computeServer.address() as AddressInfo).port}`;

    // Runtime env must be fixed before the platform modules construct clients.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ensureWorkGraphTable } = require(sibling('platform-api/dist/lib/work-graph-dynamo.js'));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ddbClient } = require(sibling('platform-api/dist/lib/aws-clients.js'));
    isolatedDdb = ddbClient;
    await ensureWorkGraphTable(ddbClient);
    // Viewer resolution reads durable conversation memberships even when this
    // case uses compute nodes, so provide the real isolated table as well.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { CreateTableCommand, DescribeTableCommand } = require('@aws-sdk/client-dynamodb');
    try {
      await ddbClient.send(new DescribeTableCommand({ TableName: `${process.env.DDB_TABLE_PREFIX}chat-members` }));
    } catch (error) {
      if ((error as { name?: string }).name !== 'ResourceNotFoundException') throw error;
      await ddbClient.send(new CreateTableCommand({
        TableName: `${process.env.DDB_TABLE_PREFIX}chat-members`,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'channel', AttributeType: 'S' },
          { AttributeName: 'userId', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'channel', KeyType: 'HASH' },
          { AttributeName: 'userId', KeyType: 'RANGE' },
        ],
      }));
    }
    try {
      await ddbClient.send(new DescribeTableCommand({ TableName: `${process.env.DDB_TABLE_PREFIX}chat-messages` }));
    } catch (error) {
      if ((error as { name?: string }).name !== 'ResourceNotFoundException') throw error;
      await ddbClient.send(new CreateTableCommand({
        TableName: `${process.env.DDB_TABLE_PREFIX}chat-messages`,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'channelId', AttributeType: 'S' },
          { AttributeName: 'messageId', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'channelId', KeyType: 'HASH' },
          { AttributeName: 'messageId', KeyType: 'RANGE' },
        ],
      }));
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createApp } = require(sibling('platform-api/dist/app.js'));
    server = await new Promise<Server>((resolve) => {
      const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Attach the same source lifecycle listener as the real middleware
    // process. No producer credential is configured here, so lifecycle
    // publication remains under the explicit signed-ingest assertions below,
    // while terminal source transitions still revoke open sessions.
    const computeEmitter = await import(sibling('agent-portal/middleware/dist/work-graph/compute-emitter.js'));
    stopComputeProducer = computeEmitter.startComputeWorkGraphProducer();
  });

  afterAll(async () => {
    stopComputeProducer?.();
    const reaper = await import(sibling('agent-portal/middleware/dist/lib/devbox-reaper.js'));
    reaper.stopReaper();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    if (computeServer.listening) {
      await new Promise<void>((resolve, reject) => computeServer.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('enforces recipient privacy, reference revocation, snapshot replay, and live WS revocation', async () => {
    const suffix = TEST_SUFFIX;
    const org = `org-${suffix}`;
    const owner = { sub: `owner-${suffix}`, org };
    const reader = { sub: `reader-${suffix}`, org };
    const outsider = { sub: `outsider-${suffix}`, org };
    const crossOrg = { sub: `cross-${suffix}`, org: `other-${suffix}` };
    const gatewayOwner = { sub: `gateway-${suffix}`, org };
    const day = new Date().toISOString().slice(0, 10);
    const graphPath = `/api/work-graph/people/${owner.sub}/graph?day=${day}&timezone=UTC`;

    const fleet = await import(sibling('agent-portal/middleware/dist/lib/devbox-fleet.js'));
    const sourceSessionId = `devbox-${suffix.slice(0, 28)}`;
    fleet.registerBox({ id: `box-${suffix}`, sessionId: sourceSessionId, ownerId: owner.sub });
    const jobs = await import(sibling('agent-portal/middleware/dist/providers/agent-jobs.js'));
    const computeJob = await jobs.enqueueJob({ kind: 'devbox:task', title: 'Integration work', createdBy: owner.sub });
    expect(computeJob).not.toBeNull();
    await jobs.claimJob(computeJob!.id, `box-${suffix}`, sourceSessionId);

    // These authenticated platform requests independently provision fixed,
    // create-only source joins for each verified principal.
    for (const identity of [owner, reader, outsider, crossOrg, gatewayOwner]) {
      expect((await json(base, '/api/work-graph/people', {}, identity)).response.status).toBe(200);
    }

    // Exercise the exact gateway producer -> durable source outbox -> signed
    // platform ingest -> projection consumer path, not a repository mock.
    const gatewayOutbox = new DdbWorkGraphSourceOutbox({
      ddbClient: isolatedDdb,
      tableName: `${process.env.DDB_TABLE_PREFIX}chat-messages`,
    });
    const gatewayPublisher = new GatewayWorkGraphSourcePublisher({
      platformApiUrl: base,
      serviceAuthSecret: SECRET,
      credentialId: 'integration-gateway',
      outbox: gatewayOutbox,
      retryDelaysMs: [],
    });
    await gatewayPublisher.publish({
      schemaVersion: 1,
      eventId: `conversation:${suffix}:1`,
      idempotencyKey: `conversation:${suffix}:1`,
      source: 'conversation',
      sourceSequence: '1',
      occurredAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(),
      actor: { actorId: gatewayOwner.sub, organizationId: org, sourceSubject: gatewayOwner.sub },
      producer: { serviceId: 'websocket-gateway', organizationId: org, credentialId: 'integration-gateway' },
      resource: { source: 'conversation', resourceId: `room-${suffix}`, resourceVersion: '1' },
      payload: {
        kind: 'conversation', lifecycle: 'contributed', conversationId: `room-${suffix}`,
        conversationKind: 'channel', safeLabel: 'Conversation',
      },
    });
    await isolatedDdb.send(new PutItemCommand({
      TableName: `${process.env.DDB_TABLE_PREFIX}chat-members`,
      Item: {
        channel: { S: `room-${suffix}` },
        userId: { S: gatewayOwner.sub },
        addedAt: { S: new Date().toISOString() },
      },
    }));
    expect(await gatewayOutbox.list(10)).toEqual([]);
    const gatewayGraph = await json(
      base,
      `/api/work-graph/people/${gatewayOwner.sub}/graph?day=${day}&timezone=UTC`,
      {},
      gatewayOwner,
    );
    expect(gatewayGraph.response.status).toBe(200);
    expect(gatewayGraph.body).toEqual(expect.objectContaining({
      nodes: expect.arrayContaining([expect.objectContaining({ kind: 'conversation' })]),
    }));

    const event = (sequence: number, lifecycle: 'started' | 'waiting') => ({
      schemaVersion: 1,
      eventId: `cloud-compute:${suffix}:${sequence}`,
      idempotencyKey: `cloud-compute:${suffix}:${sequence}`,
      source: 'cloud-compute',
      sourceSequence: String(sequence),
      occurredAt: new Date(Date.now() + sequence).toISOString(),
      receivedAt: new Date(Date.now() + sequence).toISOString(),
      actor: { actorId: owner.sub, organizationId: org, sourceSubject: owner.sub },
      producer: { serviceId: 'aws-agentcore', organizationId: org, credentialId: 'integration-compute' },
      resource: { source: 'cloud-compute', resourceId: `box:box-${suffix}`, resourceVersion: String(sequence) },
      payload: {
        kind: 'cloud-compute', lifecycle, boxId: `box-${suffix}`,
        ...(sequence === 1 ? { jobId: computeJob!.id } : {}),
        safeLabel: 'Shared compute',
      },
    });
    const ingest = async (payload: ReturnType<typeof event>) => json(base, '/internal/work-graph/ingest', {
      method: 'POST',
      headers: { [SERVICE_AUTH_HEADER]: signEnvelope(payload, { secret: SECRET, serviceId: 'aws-agentcore' }) },
      body: JSON.stringify(payload),
    });
    expect((await ingest(event(1, 'started'))).response.status).toBe(202);

    // A correctly signed producer still cannot claim another authenticated
    // actor for a source account that is durably joined to the owner.
    const forgedActor = event(99, 'started');
    forgedActor.actor.actorId = outsider.sub;
    expect((await ingest(forgedActor)).response.status).toBe(403);

    const ownerSnapshot = await json(base, graphPath, {}, owner);
    expect(ownerSnapshot.response.status).toBe(200);
    const ownerGraph = ownerSnapshot.body as {
      nodes: Array<{ id: string; kind: string }>;
      edges: Array<{ id: string }>;
    };
    const nodeId = String(ownerGraph.nodes.find((node) => node.kind === 'terminal')?.id);
    const edgeId = String(ownerGraph.edges[0]?.id);
    expect(nodeId).not.toBe('undefined');
    expect(edgeId).not.toBe('undefined');

    const grantResult = await json(base, '/api/work-graph/sharing-grants', {
      method: 'POST',
      body: JSON.stringify({
        audience: { kind: 'people', personIds: [reader.sub] },
        selection: { nodeIds: [nodeId], edgeIds: [], disclosure: 'summary' },
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      }),
    }, owner);
    expect(grantResult.response.status).toBe(201);
    const grant = (grantResult.body as { current: { id: string; revision: number } }).current;

    const readerSnapshot = await json(base, graphPath, {}, reader);
    expect(readerSnapshot.response.status).toBe(200);
    expect((readerSnapshot.body as { nodes: unknown[] }).nodes).toHaveLength(1);
    expect((await json(base, graphPath, {}, outsider)).response.status).toBe(404);
    expect((await json(base, graphPath, {}, crossOrg)).response.status).toBe(404);

    // An edge grant cannot disclose either endpoint or the edge itself.
    const edgeOnly = await json(base, '/api/work-graph/sharing-grants', {
      method: 'POST',
      body: JSON.stringify({
        audience: { kind: 'people', personIds: [outsider.sub] },
        selection: { nodeIds: [], edgeIds: [edgeId], disclosure: 'summary' },
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      }),
    }, owner);
    expect(edgeOnly.response.status).toBe(201);
    const edgeOnlySnapshot = await json(base, graphPath, {}, outsider);
    expect(edgeOnlySnapshot.response.status).toBe(200);
    expect(edgeOnlySnapshot.body).toEqual(expect.objectContaining({ nodes: [], edges: [] }));

    // A live-only grant is scoped to today's local day, never arbitrary
    // history merely because the same targets existed then.
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    expect((await json(
      base,
      `/api/work-graph/people/${owner.sub}/graph?day=${yesterday}&timezone=UTC`,
      {},
      reader,
    )).response.status).toBe(404);

    const reference = { version: 1, personId: owner.sub, day, timezone: 'UTC', target: { kind: 'node', id: nodeId } };
    const readerReference = await json(base, '/api/work-graph/references/resolve', {
      method: 'POST', body: JSON.stringify({ references: [reference] }),
    }, reader);
    const outsiderReference = await json(base, '/api/work-graph/references/resolve', {
      method: 'POST', body: JSON.stringify({ references: [reference] }),
    }, outsider);
    expect(readerReference.body).toEqual([expect.objectContaining({ state: 'available' })]);
    expect(outsiderReference.body).toEqual([{ reference, state: 'unavailable' }]);

    const publicNodeId = String((readerSnapshot.body as { nodes: Array<{ id: string }> }).nodes[0]?.id);
    const escalation = await json(base, '/api/work-graph/actions', {
      method: 'POST',
      body: JSON.stringify({ target: { kind: 'node', id: publicNodeId }, capability: 'control-terminal' }),
    }, reader);
    expect(escalation.response.status).toBe(404);
    expect(escalation.body).toEqual(expect.objectContaining({ error: 'WORK_GRAPH_UNAVAILABLE' }));

    // The real AgentCore source independently validates the durable box owner
    // before opening an observe session. Browser use goes back through the
    // authenticated platform session row; the source session id alone grants
    // nothing.
    const observeAction = await json(base, '/api/work-graph/actions', {
      method: 'POST',
      body: JSON.stringify({ target: { kind: 'node', id: publicNodeId }, capability: 'observe-terminal' }),
    }, reader);
    expect(observeAction.response.status).toBe(200);
    expect(observeAction.body).toEqual(expect.objectContaining({
      kind: 'source-session', capability: 'observe-terminal',
    }));
    const observeParts = String((observeAction.body as { connectPath: string }).connectPath).split('/').slice(-3);
    const observeSessionPath = `/api/work-graph/compute-sessions/${observeParts.map(encodeURIComponent).join('/')}`;
    expect((await json(base, observeSessionPath, {}, reader)).response.status).toBe(200);
    const observed = await json(base, `${observeSessionPath}/use`, {
      method: 'POST', body: JSON.stringify({ capability: 'observe-terminal' }),
    }, reader);
    expect(observed.body).toEqual(expect.objectContaining({
      capability: 'observe-terminal', result: expect.objectContaining({ status: expect.any(String) }),
    }));

    // Control cannot be exchanged until the owner accepts the exact request.
    const requestedControl = await json(base, '/api/work-graph/collaboration-requests', {
      method: 'POST',
      body: JSON.stringify({
        target: { kind: 'node', id: publicNodeId },
        capability: 'control-terminal',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      }),
    }, reader);
    expect(requestedControl.response.status).toBe(201);
    const controlRequest = requestedControl.body as { id: string; revision: number };
    const acceptedControl = await json(base, `/api/work-graph/collaboration-requests/${controlRequest.id}`, {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: controlRequest.revision, action: 'accept' }),
    }, owner);
    expect(acceptedControl.response.status).toBe(200);
    const controlAction = await json(base, '/api/work-graph/actions', {
      method: 'POST',
      body: JSON.stringify({ target: { kind: 'node', id: publicNodeId }, capability: 'control-terminal' }),
    }, reader);
    expect(controlAction.response.status).toBe(200);
    expect(controlAction.body).toEqual(expect.objectContaining({
      kind: 'source-session', capability: 'control-terminal',
    }));
    const controlParts = String((controlAction.body as { connectPath: string }).connectPath).split('/').slice(-3);
    const controlSessionPath = `/api/work-graph/compute-sessions/${controlParts.map(encodeURIComponent).join('/')}`;
    const controlled = await json(base, `${controlSessionPath}/use`, {
      method: 'POST', body: JSON.stringify({ capability: 'control-terminal' }),
    }, reader);
    expect(controlled.response.status).toBe(200);
    expect(controlled.body).toEqual(expect.objectContaining({
      result: expect.objectContaining({ cancelled: true }),
    }));
    expect((await json(base, observeSessionPath, {}, reader)).response.status).toBe(404);

    // Mutation between the HTTP snapshot and WS subscribe is replayed from
    // the signed cursor, closing the classic snapshot/subscribe race.
    expect((await ingest(event(2, 'waiting'))).response.status).toBe(202);
    const frames: unknown[] = [];
    const platform = new PlatformWorkGraphClient({
      platformApiUrl: base,
      serviceAuthSecret: SECRET,
      pollIntervalMs: 50,
    });
    const ws = new WorkGraphSubscriptionService({
      cursorCodec: new WorkGraphCursorCodec({ secret: SECRET }),
      resolveViewer: async () => ({ viewerId: reader.sub, organizationId: org, conversationIds: [] }),
      authorization: platform,
      source: platform,
      transport: { send: async (_clientId, frame) => { frames.push(frame); } },
      enabled: true,
    });
    await ws.subscribe('reader-client', {
      personId: owner.sub,
      day,
      timezone: 'UTC',
      cursor: String((readerSnapshot.body as { cursor: string }).cursor),
      subscriptionGeneration: 'generation-1',
    });
    expect(frames).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'work-graph', action: 'stream', payload: expect.objectContaining({ kind: 'delta' }) }),
    ]));

    // The gateway independently rejects a genuine but expired signed cursor.
    const claims = new WorkGraphCursorCodec({ secret: SECRET }).verify(
      String((readerSnapshot.body as { cursor: string }).cursor),
    );
    const expiredCursor = new WorkGraphCursorCodec({
      secret: SECRET,
      now: () => Date.now() - (31 * 60_000),
    }).issue({
      scope: {
        organizationId: claims.organizationId,
        viewerId: claims.viewerId,
        personId: claims.personId,
        day: claims.day,
        timezone: claims.timezone,
        policyRevision: claims.policyRevision,
      },
      watermark: claims.watermark,
      subscriptionGeneration: 'expired-generation',
    });
    const expiredFrames: unknown[] = [];
    const expiredWs = new WorkGraphSubscriptionService({
      cursorCodec: new WorkGraphCursorCodec({ secret: SECRET }),
      resolveViewer: async () => ({ viewerId: reader.sub, organizationId: org, conversationIds: [] }),
      authorization: platform,
      source: platform,
      transport: { send: async (_clientId, frame) => { expiredFrames.push(frame); } },
      enabled: true,
    });
    await expiredWs.subscribe('expired-reader', {
      personId: owner.sub,
      day,
      timezone: 'UTC',
      cursor: expiredCursor,
      subscriptionGeneration: 'expired-generation',
    });
    expect(expiredFrames.at(-1)).toEqual(expect.objectContaining({
      type: 'work-graph',
      payload: expect.objectContaining({ kind: 'invalidate', reason: 'cursor-expired' }),
    }));

    // The accepted control action above stops the backing source and may close
    // the replay subscription with a source-policy revision before the grant
    // pause below. Fence that independent transition, then use a fresh
    // post-stop snapshot/subscription to prove the pause reason deterministically.
    await ws.onClientDisconnect('reader-client');

    const revocableObserve = await json(base, '/api/work-graph/actions', {
      method: 'POST',
      body: JSON.stringify({ target: { kind: 'node', id: publicNodeId }, capability: 'observe-terminal' }),
    }, reader);
    expect(revocableObserve.response.status).toBe(200);
    const revocableParts = String((revocableObserve.body as { connectPath: string }).connectPath).split('/').slice(-3);
    const revocablePath = `/api/work-graph/compute-sessions/${revocableParts.map(encodeURIComponent).join('/')}`;
    expect((await json(base, revocablePath, {}, reader)).response.status).toBe(200);

    const prePauseSnapshot = await json(base, graphPath, {}, reader);
    expect(prePauseSnapshot.response.status).toBe(200);
    const pauseFrames: unknown[] = [];
    // Keep this proof on the real platform boundary, but prevent its periodic
    // policy-revision fence from racing the explicit post-commit revalidation.
    // The fast-poll outage behavior remains covered independently below.
    const pausePlatform = new PlatformWorkGraphClient({
      platformApiUrl: base,
      serviceAuthSecret: SECRET,
      pollIntervalMs: 60_000,
    });
    const pauseWs = new WorkGraphSubscriptionService({
      cursorCodec: new WorkGraphCursorCodec({ secret: SECRET }),
      resolveViewer: async () => ({ viewerId: reader.sub, organizationId: org, conversationIds: [] }),
      authorization: pausePlatform,
      source: pausePlatform,
      transport: { send: async (_clientId, frame) => { pauseFrames.push(frame); } },
      enabled: true,
    });
    await pauseWs.subscribe('pause-reader', {
      personId: owner.sub,
      day,
      timezone: 'UTC',
      cursor: String((prePauseSnapshot.body as { cursor: string }).cursor),
      subscriptionGeneration: 'pause-generation',
    });
    expect(pauseWs.getStats().activeSubscriptions).toBe(1);

    const paused = await json(base, `/api/work-graph/sharing-grants/${grant.id}`, {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: grant.revision, action: 'pause' }),
    }, owner);
    expect(paused.response.status).toBe(200);
    await pauseWs.revalidateAll();
    expect(pauseFrames.at(-1)).toEqual(expect.objectContaining({
      type: 'work-graph',
      payload: expect.objectContaining({ kind: 'invalidate', reason: 'sharing-stopped' }),
    }));
    expect((await json(base, graphPath, {}, reader)).response.status).toBe(404);
    expect((await json(base, revocablePath, {}, reader)).response.status).toBe(404);
    expect((await json(base, '/api/work-graph/references/resolve', {
      method: 'POST', body: JSON.stringify({ references: [reference] }),
    }, reader)).body).toEqual([{ reference, state: 'unavailable' }]);

    // Once the backing authorization service is unavailable, an otherwise
    // valid owner stream is actively invalidated instead of remaining open.
    const latestOwner = await json(base, graphPath, {}, owner);
    const outageFrames: unknown[] = [];
    const outageWs = new WorkGraphSubscriptionService({
      cursorCodec: new WorkGraphCursorCodec({ secret: SECRET }),
      resolveViewer: async () => ({ viewerId: owner.sub, organizationId: org, conversationIds: [] }),
      authorization: platform,
      source: platform,
      transport: { send: async (_clientId, frame) => { outageFrames.push(frame); } },
      enabled: true,
    });
    const latestOwnerClaims = new WorkGraphCursorCodec({ secret: SECRET }).verify(
      String((latestOwner.body as { cursor: string }).cursor),
    );
    await outageWs.subscribe('owner-outage', {
      personId: owner.sub,
      day,
      timezone: 'UTC',
      cursor: String((latestOwner.body as { cursor: string }).cursor),
      subscriptionGeneration: latestOwnerClaims.subscriptionGeneration,
    });
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(outageFrames.at(-1)).toEqual(expect.objectContaining({
      type: 'work-graph',
      payload: expect.objectContaining({ kind: 'invalidate', reason: 'source-authorization-unavailable' }),
    }));
  });
});
