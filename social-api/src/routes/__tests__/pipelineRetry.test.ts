// social-api/src/routes/__tests__/pipelineRetry.test.ts
//
// Unit tests for pipelineRunActionsRouter: POST /force-fail (hub#1285).

import express, { type NextFunction, type Request, type Response } from 'express';

// --- module-level mocks (must precede route import) -------------------------

const mockRunRepoGet = jest.fn();
const mockRunRepoPut = jest.fn();

jest.mock('../../repositories/PipelineRunRepository', () => ({
  PipelineRunRepository: jest.fn().mockImplementation(() => ({
    get: mockRunRepoGet,
    put: mockRunRepoPut,
  })),
}));

jest.mock('../../lib/ddb-client', () => ({
  getDynamoClient: jest.fn().mockReturnValue({}),
}));

jest.mock('../../lib/redis-client', () => ({
  getRedisClient: async () => null,
}));

jest.mock('../../lib/logger', () => ({
  withContext: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  }),
}));

jest.mock('../pipelineTriggers', () => ({
  getPipelineBridge: jest.fn().mockReturnValue(null),
}));

import { pipelineRunActionsRouter } from '../pipelineRetry';
import { errorHandler } from '../../middleware/error-handler';
import { getPipelineBridge } from '../pipelineTriggers';

// ---------------------------------------------------------------------------
// Test rig
// ---------------------------------------------------------------------------

interface MockRes {
  statusCode: number;
  body: unknown;
  ended: boolean;
  finished: Promise<void>;
  status(code: number): MockRes;
  json(body: unknown): MockRes;
  setHeader(_n: string, _v: unknown): MockRes;
  getHeader(_n: string): unknown;
  end(...args: unknown[]): MockRes;
}

function mockRes(): MockRes {
  let resolve!: () => void;
  const finished = new Promise<void>((r) => { resolve = r; });
  const r: MockRes = {
    statusCode: 200, body: undefined, ended: false, finished,
    status(code) { this.statusCode = code; return this; },
    json(b) { this.body = b; this.ended = true; resolve(); return this; },
    setHeader() { return this; },
    getHeader() { return undefined; },
    end(..._args) { this.ended = true; resolve(); return this; },
  };
  return r;
}

async function run(
  app: express.Express,
  method: string,
  url: string,
  opts: { body?: unknown; userId?: string } = {},
): Promise<MockRes> {
  const res = mockRes();
  const req = {
    method: method.toUpperCase(),
    url,
    originalUrl: url,
    path: url,
    headers: { 'content-type': 'application/json' },
    query: {},
    body: opts.body ?? {},
    user: { sub: opts.userId ?? 'user-1' },
    params: {},
  } as unknown as Request;
  await new Promise<void>((resolveOuter, reject) => {
    const finalHandler = (err?: unknown): void => {
      if (err) { reject(err); return; }
      if (!res.ended) res.status(404).json({ error: 'route not found' });
      resolveOuter();
    };
    (app as unknown as (req: Request, res: Response, next: NextFunction) => void)(
      req, res as unknown as Response, finalHandler,
    );
    res.finished.then(() => resolveOuter()).catch(reject);
  });
  return res;
}

function buildApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (!(req as Request & { user?: unknown }).user) {
      (req as Request & { user?: { sub: string } }).user = { sub: 'user-1' };
    }
    next();
  });
  // Mirror routes/index.ts mount.
  app.use('/pipelines/:pipelineId/runs/:runId', pipelineRunActionsRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  (getPipelineBridge as jest.Mock).mockReturnValue(null);
});

// ---------------------------------------------------------------------------
// POST /pipelines/:pipelineId/runs/:runId/force-fail
// ---------------------------------------------------------------------------

describe('POST /pipelines/:pipelineId/runs/:runId/force-fail', () => {
  const app = buildApp();

  test('202 + interrupted status for a running+stuck run', async () => {
    const stuckRun = {
      pipelineId: 'p1',
      runId: 'r1',
      status: 'running',
      stuckAt: '2026-01-01T00:00:00.000Z',
      triggeredBy: 'user-1',
      triggerType: 'manual',
      startedAt: '2026-01-01T00:00:00.000Z',
    };
    mockRunRepoGet.mockResolvedValueOnce(stuckRun);
    mockRunRepoPut.mockResolvedValueOnce(undefined);

    const res = await run(app, 'POST', '/pipelines/p1/runs/r1/force-fail');

    expect(res.statusCode).toBe(202);
    const body = res.body as { runId: string; status: string; hint: string; at: string };
    expect(body.runId).toBe('r1');
    expect(body.status).toBe('interrupted');
    expect(typeof body.hint).toBe('string');
    expect(typeof body.at).toBe('string');
  });

  test('put() is called with status=interrupted and stuckAt cleared', async () => {
    const stuckRun = {
      pipelineId: 'p1',
      runId: 'r1',
      status: 'running',
      stuckAt: '2026-01-01T00:00:00.000Z',
      triggeredBy: 'user-1',
      triggerType: 'manual',
      startedAt: '2026-01-01T00:00:00.000Z',
    };
    mockRunRepoGet.mockResolvedValueOnce(stuckRun);
    mockRunRepoPut.mockResolvedValueOnce(undefined);

    await run(app, 'POST', '/pipelines/p1/runs/r1/force-fail');

    expect(mockRunRepoPut).toHaveBeenCalledTimes(1);
    const saved = (mockRunRepoPut.mock.calls[0] as [Record<string, unknown>])[0];
    expect(saved.status).toBe('interrupted');
    expect(saved.stuckAt).toBeUndefined();
    expect(typeof saved.completedAt).toBe('string');
  });

  test('404 when run does not exist', async () => {
    mockRunRepoGet.mockResolvedValueOnce(null);

    const res = await run(app, 'POST', '/pipelines/p1/runs/missing/force-fail');

    expect(res.statusCode).toBe(404);
    const body = res.body as { error: string };
    expect(body.error).toMatch(/not found/i);
  });

  test('400 when run status is not running', async () => {
    mockRunRepoGet.mockResolvedValueOnce({
      pipelineId: 'p1',
      runId: 'r1',
      status: 'succeeded',
      stuckAt: undefined,
      triggeredBy: 'user-1',
      triggerType: 'manual',
      startedAt: '2026-01-01T00:00:00.000Z',
    });

    const res = await run(app, 'POST', '/pipelines/p1/runs/r1/force-fail');

    expect(res.statusCode).toBe(400);
    const body = res.body as { error: string };
    expect(body.error).toMatch(/succeeded/);
  });

  test('400 when run is running but not flagged stuck', async () => {
    mockRunRepoGet.mockResolvedValueOnce({
      pipelineId: 'p1',
      runId: 'r1',
      status: 'running',
      stuckAt: undefined,
      triggeredBy: 'user-1',
      triggerType: 'manual',
      startedAt: '2026-01-01T00:00:00.000Z',
    });

    const res = await run(app, 'POST', '/pipelines/p1/runs/r1/force-fail');

    expect(res.statusCode).toBe(400);
    const body = res.body as { error: string };
    expect(body.error).toMatch(/not.*stuck|stuck/i);
  });

  test('best-effort bridge.cancelRun is attempted when bridge is wired', async () => {
    const stuckRun = {
      pipelineId: 'p1',
      runId: 'r1',
      status: 'running',
      stuckAt: '2026-01-01T00:00:00.000Z',
      triggeredBy: 'user-1',
      triggerType: 'manual',
      startedAt: '2026-01-01T00:00:00.000Z',
    };
    mockRunRepoGet.mockResolvedValueOnce(stuckRun);
    mockRunRepoPut.mockResolvedValueOnce(undefined);

    const cancelRun = jest.fn().mockResolvedValue(undefined);
    (getPipelineBridge as jest.Mock).mockReturnValue({ cancelRun });

    await run(app, 'POST', '/pipelines/p1/runs/r1/force-fail');

    // Give the fire-and-forget promise a tick to run.
    await new Promise((r) => setImmediate(r));
    expect(cancelRun).toHaveBeenCalledWith('r1', 'user-1');
  });
});
