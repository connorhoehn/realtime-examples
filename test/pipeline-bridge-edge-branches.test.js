// test/pipeline-bridge-edge-branches.test.js
//
// Covers uncovered branches in src/pipeline-bridge/pipeline-bridge.ts:
//   212, 215   — constructor guards (no eventSource / no pipelineService)
//   248-249    — start() already-started guard (warn + return)
//   270        — start() throw when eventSource lacks subscribeAll and on
//   292-296    — stop() unsubscribe fallbacks: off / removeListener / catch
//   308-315    — stop() backpressure listener: removeListener fallback + catch
//   330-331    — _handleEvent non-object event (malformed warn)
//   346-347    — _handleEvent missing/invalid eventType warn
//   381        — getLastEventAt() return value
//   537-545    — _emit() async-reject catch + sync-throw catch

'use strict';

const EventEmitter = require('events');
const { PipelineBridge } = require('../src/pipeline-bridge/pipeline-bridge');

// ── helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makePipelineService({ emitImpl } = {}) {
  return { emitEvent: emitImpl ?? jest.fn() };
}

function makeEventSource() {
  return new EventEmitter();
}

// ── constructor guards ────────────────────────────────────────────────────────

describe('PipelineBridge — constructor guards', () => {
  test('throws when eventSource is omitted (line 212)', () => {
    expect(() =>
      new PipelineBridge({ pipelineService: makePipelineService() }),
    ).toThrow(/eventSource is required/);
  });

  test('throws when pipelineService is omitted (line 215)', () => {
    expect(() =>
      new PipelineBridge({ eventSource: makeEventSource() }),
    ).toThrow(/pipelineService with .emitEvent is required/);
  });

  test('throws when pipelineService lacks emitEvent (line 215)', () => {
    expect(() =>
      new PipelineBridge({ eventSource: makeEventSource(), pipelineService: {} }),
    ).toThrow(/pipelineService with .emitEvent is required/);
  });
});

// ── start() already-started guard (lines 248-249) ────────────────────────────

describe('PipelineBridge — start() double-call', () => {
  test('logs warn and returns early on second start() call', () => {
    const logger = makeLogger();
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      logger,
    });
    bridge.start();
    bridge.start(); // second call — should warn
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('start() called but bridge already started'),
    );
    bridge.stop();
  });
});

// ── start() throws when eventSource lacks subscribeAll and on (line 270) ─────

describe('PipelineBridge — start() invalid eventSource', () => {
  test('throws when eventSource has neither subscribeAll nor on', () => {
    const bridge = new PipelineBridge({
      eventSource: { emit: jest.fn() }, // has emit but not subscribeAll or on
      pipelineService: makePipelineService(),
    });
    expect(() => bridge.start()).toThrow(
      /eventSource must expose subscribeAll\(handler\) or on\(event, handler\)/,
    );
  });
});

// ── stop() unsubscribe fallbacks (lines 292-296) ─────────────────────────────

describe('PipelineBridge — stop() unsubscribe paths', () => {
  test('uses eventSource.off when no _unsubscribe and off is available (line 292)', () => {
    const off = jest.fn();
    const on = jest.fn();
    const es = { on, off }; // has on + off, no subscribeAll → uses on path, then off in stop
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
    bridge.start();
    bridge.stop();
    expect(off).toHaveBeenCalledWith('event', expect.any(Function));
  });

  test('uses eventSource.removeListener when off is absent (lines 293-294)', () => {
    const removeListener = jest.fn();
    const on = jest.fn();
    const es = { on, removeListener }; // no off → falls back to removeListener
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
    bridge.start();
    bridge.stop();
    expect(removeListener).toHaveBeenCalledWith('event', expect.any(Function));
  });

  test('stop() catch block logs warn when unsubscribe throws (lines 295-296)', () => {
    const logger = makeLogger();
    const es = {
      on: jest.fn(),
      off: jest.fn().mockImplementation(() => { throw new Error('off failed'); }),
    };
    const bridge = new PipelineBridge({
      eventSource: es,
      pipelineService: makePipelineService(),
      logger,
    });
    bridge.start();
    expect(() => bridge.stop()).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('error during stop()'),
      expect.anything(),
    );
  });
});

// ── stop() backpressure listener removal fallbacks (lines 308-315) ───────────

describe('PipelineBridge — stop() backpressure listener fallbacks', () => {
  test('uses removeListener when backpressureController.off is absent (lines 309-312)', () => {
    const removeListener = jest.fn();
    const bpController = {
      on: jest.fn(),
      // no .off — should fall back to removeListener
      removeListener,
    };
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      backpressureController: bpController,
    });
    bridge.start();
    bridge.stop();
    expect(removeListener).toHaveBeenCalledWith(
      'bp.dropped.count',
      expect.any(Function),
    );
  });

  test('stop() catch block calls debug when backpressure detach throws (lines 314-315)', () => {
    const logger = makeLogger();
    const bpController = {
      on: jest.fn(),
      off: jest.fn().mockImplementation(() => { throw new Error('bp off failed'); }),
    };
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      backpressureController: bpController,
      logger,
    });
    bridge.start();
    expect(() => bridge.stop()).not.toThrow();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('error detaching backpressure listener'),
      expect.anything(),
    );
  });
});

// ── _handleEvent malformed event (lines 330-331) ─────────────────────────────

describe('PipelineBridge — _handleEvent malformed event', () => {
  test('warns and returns when event is not an object (lines 330-331)', () => {
    const logger = makeLogger();
    const ps = makePipelineService();
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger });
    bridge.start();
    es.emit('event', 'this-is-a-string');
    es.emit('event', null);
    es.emit('event', 42);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('received malformed event (not an object)'),
      expect.anything(),
    );
    expect(ps.emitEvent).not.toHaveBeenCalled();
    bridge.stop();
  });
});

// ── _handleEvent missing/invalid eventType (lines 346-347) ───────────────────

describe('PipelineBridge — _handleEvent missing eventType', () => {
  test('warns and returns when eventType is missing or invalid (lines 346-347)', () => {
    const logger = makeLogger();
    const ps = makePipelineService();
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger });
    bridge.start();
    es.emit('event', { payload: { runId: 'r1' } }); // no eventType
    es.emit('event', { eventType: 123, payload: {} }); // non-string eventType
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('received event with missing/invalid eventType'),
      expect.anything(),
    );
    expect(ps.emitEvent).not.toHaveBeenCalled();
    bridge.stop();
  });
});

// ── getLastEventAt() (line 381) ───────────────────────────────────────────────

describe('PipelineBridge — getLastEventAt', () => {
  test('returns null before any event and a number after one (line 381)', () => {
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
    bridge.start();
    expect(bridge.getLastEventAt()).toBeNull();
    const before = Date.now();
    es.emit('event', { eventType: 'pipeline.run.started', payload: { runId: 'r1' } });
    const after = Date.now();
    const ts = bridge.getLastEventAt();
    expect(typeof ts).toBe('number');
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
    bridge.stop();
  });
});

// ── _emit() error handling (lines 537-545) ────────────────────────────────────

describe('PipelineBridge — _emit error handling', () => {
  test('logs error when pipelineService.emitEvent returns a rejecting promise (lines 537-543)', async () => {
    const logger = makeLogger();
    const es = makeEventSource();
    const ps = makePipelineService({
      emitImpl: jest.fn().mockReturnValue(Promise.reject(new Error('emit async fail'))),
    });
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger });
    bridge.start();
    es.emit('event', { eventType: 'pipeline.run.started', payload: { runId: 'r1' } });
    // Let the microtask rejection catch run
    await new Promise((r) => setImmediate(r));
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('emitEvent rejected'),
      expect.anything(),
    );
    bridge.stop();
  });

  test('logs error when pipelineService.emitEvent throws synchronously (lines 544-549)', () => {
    const logger = makeLogger();
    const es = makeEventSource();
    const ps = makePipelineService({
      emitImpl: jest.fn().mockImplementation(() => { throw new Error('emit sync fail'); }),
    });
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger });
    bridge.start();
    expect(() => {
      es.emit('event', { eventType: 'pipeline.run.started', payload: { runId: 'r1' } });
    }).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('emitEvent threw'),
      expect.anything(),
    );
    bridge.stop();
  });
});
