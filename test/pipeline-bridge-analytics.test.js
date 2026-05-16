// test/pipeline-bridge-analytics.test.js
//
// Pins remaining uncovered branches in src/pipeline-bridge/pipeline-bridge.ts:
//   152  — mapBusEventToWireEvent: non-string type passes through unchanged
//   210  — constructor default-param (no-arg instantiation → guard fires)
//   266  — subscribeAll unsub return is non-function → _unsubscribe = null
//   276  — timer.unref() not a function (false branch)
//   285  — stop() called before start() → returns immediately
//   352  — null/non-object payload → safePayload = {}
//   358  — TOKEN_EVENT_TYPE without runId → inter-token gap skipped
//   369  — event without runId → pipeline:run:* channel not emitted
//   410  — _countTokensInWindows: token within window counted
//   455  — _recordInterTokenGap: gap < 0 → early return
//   471  — _finalizeInterTokenHistogram: no entry → return
//   475  — _finalizeInterTokenHistogram: entry.total === 0 → return
//   489  — _finalizeInterTokenHistogram: steady stream classification
//   501  — _finalizeInterTokenHistogram: bursty stream classification

'use strict';

const EventEmitter = require('events');
const { PipelineBridge, mapBusEventToWireEvent } = require('../src/pipeline-bridge/pipeline-bridge');

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makePipelineService() {
  return { emitEvent: jest.fn() };
}

function makeEventSource() {
  return new EventEmitter();
}

// ── mapBusEventToWireEvent non-string type (line 152) ─────────────────────

describe('mapBusEventToWireEvent — non-string type (line 152)', () => {
  test('passes non-string type through without replace() (line 152 false branch)', () => {
    const result = mapBusEventToWireEvent({
      type: 42,          // non-string
      payload: { x: 1 },
      version: 3,
      timestamp: 1000,
      sourceNodeId: 'n1',
    });
    expect(result.eventType).toBe(42);
    expect(result.payload).toEqual({ x: 1 });
    expect(result.seq).toBe(3);
  });
});

// ── constructor default param (line 210) ─────────────────────────────────

describe('PipelineBridge constructor — default param (line 210)', () => {
  test('new PipelineBridge() with no args hits default param and throws', () => {
    expect(() => new PipelineBridge()).toThrow(/eventSource is required/);
  });
});

// ── subscribeAll path (line 266) ─────────────────────────────────────────

describe('PipelineBridge — subscribeAll path (line 266)', () => {
  test('subscribeAll returning null → _unsubscribe is null (line 266 null branch)', () => {
    const subscribeAll = jest.fn().mockReturnValue(null); // returns null, not a function
    const es = { subscribeAll };
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
    bridge.start();
    expect(bridge._unsubscribe).toBeNull();
    bridge.stop();
  });

  test('subscribeAll returning a function → _unsubscribe is that function (line 266 truthy branch)', () => {
    const unsub = jest.fn();
    const es = { subscribeAll: jest.fn().mockReturnValue(unsub) };
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
    bridge.start();
    expect(bridge._unsubscribe).toBe(unsub);
    bridge.stop();
    expect(unsub).toHaveBeenCalled();
  });
});

// ── timer.unref not a function (line 276) ────────────────────────────────

describe('PipelineBridge — timer.unref false branch (line 276)', () => {
  test('start() does not throw when setInterval returns object without unref()', () => {
    const fakeTimer = { _fakeTimer: true }; // no .unref property
    const savedSetInterval = global.setInterval;
    const savedClearInterval = global.clearInterval;
    global.setInterval = jest.fn().mockReturnValue(fakeTimer);
    global.clearInterval = jest.fn();
    try {
      const es = makeEventSource();
      const bridge = new PipelineBridge({ eventSource: es, pipelineService: makePipelineService() });
      expect(() => bridge.start()).not.toThrow();
      bridge.stop();
    } finally {
      global.setInterval = savedSetInterval;
      global.clearInterval = savedClearInterval;
    }
  });
});

// ── stop() before start() (line 285) ─────────────────────────────────────

describe('PipelineBridge — stop() before start() (line 285)', () => {
  test('stop() on unstarted bridge returns silently', () => {
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
    });
    expect(() => bridge.stop()).not.toThrow();
  });
});

// ── null payload → safePayload = {} (line 352) ───────────────────────────

describe('PipelineBridge — null/non-object payload (line 352)', () => {
  test('null payload is replaced with {} — emitEvent is still called (line 352 false branch)', () => {
    const ps = makePipelineService();
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger: makeLogger() });
    bridge.start();
    es.emit('event', { eventType: 'pipeline.run.started', payload: null });
    // emitEvent is called with an empty-object payload
    expect(ps.emitEvent).toHaveBeenCalledWith(
      'pipeline:all',
      'pipeline.run.started',
      {},
      expect.any(Object),
    );
    bridge.stop();
  });

  test('string payload is replaced with {} (line 352 false branch)', () => {
    const ps = makePipelineService();
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger: makeLogger() });
    bridge.start();
    es.emit('event', { eventType: 'pipeline.run.started', payload: 'not-an-object' });
    expect(ps.emitEvent).toHaveBeenCalledWith('pipeline:all', 'pipeline.run.started', {}, expect.any(Object));
    bridge.stop();
  });
});

// ── TOKEN event without runId (line 358) ─────────────────────────────────

describe('PipelineBridge — token event without runId (line 358)', () => {
  test('pipeline.llm.token without runId records token rate but skips inter-token gap (line 358 false)', () => {
    const ps = makePipelineService();
    const es = makeEventSource();
    const logger = makeLogger();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger });
    bridge.start();
    // No runId in payload — inter-token gap recording is skipped
    es.emit('event', { eventType: 'pipeline.llm.token', payload: {} });
    // Token ring should have 1 entry
    const rate = bridge.getTokenRate();
    expect(rate.windowSize).toBe(1);
    // No inter-token entry for any run
    expect(bridge._interTokenByRun.size).toBe(0);
    bridge.stop();
  });
});

// ── event without runId (line 369) ───────────────────────────────────────

describe('PipelineBridge — event without runId (line 369)', () => {
  test('event without runId emits to pipeline:all but not pipeline:run:* (line 369 false)', () => {
    const ps = makePipelineService();
    const es = makeEventSource();
    const bridge = new PipelineBridge({ eventSource: es, pipelineService: ps, logger: makeLogger() });
    bridge.start();
    es.emit('event', { eventType: 'pipeline.run.started', payload: { stepId: 's1' } /* no runId */ });
    const channels = ps.emitEvent.mock.calls.map((c) => c[0]);
    expect(channels).toContain('pipeline:all');
    expect(channels.some((ch) => ch.startsWith('pipeline:run:'))).toBe(false);
    bridge.stop();
  });
});

// ── _countTokensInWindows with token in window (line 410) ────────────────

describe('PipelineBridge — _countTokensInWindows (line 410)', () => {
  test('token within 1s window is counted (line 410)', () => {
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
    });
    bridge.start();
    const now = Date.now();
    bridge._recordTokenEvent(now - 500); // 500ms ago, within 1s window
    const counts = bridge._countTokensInWindows(now, [1000]);
    expect(counts[0]).toBe(1);
    bridge.stop();
  });
});

// ── _recordInterTokenGap negative gap (line 455) ─────────────────────────

describe('PipelineBridge — _recordInterTokenGap negative gap (line 455)', () => {
  test('backwards timestamp produces gap < 0 → early return, total stays at 0 (line 455)', () => {
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
    });
    bridge.start();
    // First call creates the entry (total stays 0, returns immediately)
    bridge._recordInterTokenGap('r1', 1000);
    // Second call with earlier timestamp → negative gap → early return
    bridge._recordInterTokenGap('r1', 800);
    const entry = bridge._interTokenByRun.get('r1');
    expect(entry.total).toBe(0);
    bridge.stop();
  });
});

// ── _finalizeInterTokenHistogram: no entry (line 471) ────────────────────

describe('PipelineBridge — _finalizeInterTokenHistogram no entry (line 471)', () => {
  test('finalizing unknown runId is a no-op (line 471)', () => {
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      logger: makeLogger(),
    });
    bridge.start();
    expect(() => bridge._finalizeInterTokenHistogram('no-such-run')).not.toThrow();
    bridge.stop();
  });
});

// ── _finalizeInterTokenHistogram: total === 0 (line 475) ─────────────────

describe('PipelineBridge — _finalizeInterTokenHistogram total=0 (line 475)', () => {
  test('entry with total=0 is deleted without logging histogram (line 475)', () => {
    const logger = makeLogger();
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      logger,
    });
    bridge.start();
    // Seed a zero-total entry (first _recordInterTokenGap call creates entry + returns)
    bridge._recordInterTokenGap('r-zero', 1000);
    expect(bridge._interTokenByRun.get('r-zero').total).toBe(0);
    bridge._finalizeInterTokenHistogram('r-zero');
    // Entry should be deleted, histogram not logged
    expect(bridge._interTokenByRun.has('r-zero')).toBe(false);
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('inter-token histogram'));
    bridge.stop();
  });
});

// ── _finalizeInterTokenHistogram: steady stream (line 489) ───────────────

describe('PipelineBridge — _finalizeInterTokenHistogram steady stream (line 489)', () => {
  test('all gaps < 10ms → median < 25ms and p95 < 100ms → steady log (line 489)', () => {
    const logger = makeLogger();
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      logger,
    });
    bridge.start();
    // Manually inject a steady entry (3 gaps all 5ms)
    bridge._interTokenByRun.set('r-steady', {
      lastTs: 115,
      buckets: [3, 0, 0, 0, 0, 0, 0, 0],
      gaps: [5, 5, 5],
      total: 3,
      maxGap: 5,
    });
    bridge._finalizeInterTokenHistogram('r-steady');
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('stream is steady'),
    );
    bridge.stop();
  });
});

// ── _finalizeInterTokenHistogram: bursty stream (line 501) ───────────────

describe('PipelineBridge — _finalizeInterTokenHistogram bursty stream (line 501)', () => {
  test('gaps > 100ms → median > 100ms → bursty log (line 501)', () => {
    const logger = makeLogger();
    const bridge = new PipelineBridge({
      eventSource: makeEventSource(),
      pipelineService: makePipelineService(),
      logger,
    });
    bridge.start();
    // Manually inject a bursty entry (3 gaps all 200ms)
    bridge._interTokenByRun.set('r-bursty', {
      lastTs: 700,
      buckets: [0, 0, 0, 0, 3, 0, 0, 0],
      gaps: [200, 200, 200],
      total: 3,
      maxGap: 200,
    });
    bridge._finalizeInterTokenHistogram('r-bursty');
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('stream is bursty'),
    );
    bridge.stop();
  });
});
