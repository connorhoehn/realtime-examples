// NFR #76: the 1 s outbox drain tick must not reject when DynamoDB is down.
import { createBackoffTick } from '../../src/work-graph/backoffTick';

test('a failing tick resolves, backs off exponentially, and logs recovery', async () => {
    const clock = { t: 0 };
    const logger = { warn: jest.fn(), info: jest.fn() };
    let fail = true;
    const run = jest.fn(async () => { if (fail) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); });
    const tick = createBackoffTick('drain', run, { logger, now: () => clock.t, baseMs: 1000, maxBackoffMs: 4000 });

    await expect(tick()).resolves.toBeUndefined();        // t=0 fails, next at 1000
    expect(logger.warn).toHaveBeenCalledTimes(1);
    clock.t = 500; await tick();                            // skipped
    expect(run).toHaveBeenCalledTimes(1);
    clock.t = 1000; await tick();                           // fails, next at 3000
    clock.t = 2999; await tick();
    expect(run).toHaveBeenCalledTimes(2);
    clock.t = 3000; await tick();                           // fails, capped: next at 7000
    clock.t = 6999; await tick();
    expect(run).toHaveBeenCalledTimes(3);
    fail = false;
    clock.t = 7000; await tick();
    expect(logger.info).toHaveBeenCalledWith({ failures: 3 }, 'drain: recovered');
    clock.t = 7001; await tick();                           // back to every tick
    expect(run).toHaveBeenCalledTimes(5);
    expect(logger.warn).toHaveBeenCalledTimes(1);           // first failure only (then every 10th)
});
