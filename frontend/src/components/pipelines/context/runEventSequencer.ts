// NFR #170: put a run's progress frames back in the order the platform
// emitted them.
//
// With the Redis relay off, the gateway reads the MQ `pipeline-events` queue
// as a work queue: two replicas each take some of a run's events and forward
// them to each other, so a client can hear `step.started` before the
// `run.started` that preceded it (Loop 28 (ppt), #169). platform-api numbers
// every progress event of a run 1, 2, 3 … (`payload.runSeq`,
// `busRunSeq.ts`). Frames are released in that order: one that arrives ahead
// of a missing number waits until the gap fills or `gapMs` passes, then
// everything held goes out in order. A frame without a number (tokens,
// checkpoints, older platforms) and a frame whose number was already passed
// (late, or a resumed run starting again at 1) are delivered at once — late
// is better than lost, and the reducer tolerates it.

export interface SequencedFrame {
  payload?: unknown;
}

interface RunState {
  /** The next number to release; null until the run's first frame. */
  next: number | null;
  held: Map<number, SequencedFrame>;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface RunEventSequencerOptions<F extends SequencedFrame> {
  deliver: (frame: F) => void;
  /** How long a frame waits for a missing earlier number. */
  gapMs?: number;
  maxRuns?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

function sequenceOf(frame: SequencedFrame): { key: string; runSeq: number } | null {
  const p = frame.payload as { runId?: unknown; runSeq?: unknown } | null | undefined;
  if (!p || typeof p !== 'object') return null;
  if (typeof p.runId !== 'string' || !p.runId) return null;
  if (typeof p.runSeq !== 'number' || !Number.isInteger(p.runSeq) || p.runSeq < 1) return null;
  return { key: p.runId, runSeq: p.runSeq };
}

export class RunEventSequencer<F extends SequencedFrame> {
  private readonly runs = new Map<string, RunState>();
  private readonly deliver: (frame: F) => void;
  private readonly gapMs: number;
  private readonly maxRuns: number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (t: ReturnType<typeof setTimeout>) => void;
  /** Frames released after waiting on a gap that never filled. */
  gapsTimedOut = 0;
  /** Frames that arrived ahead of an earlier one and were held. */
  reordered = 0;

  constructor(opts: RunEventSequencerOptions<F>) {
    this.deliver = opts.deliver;
    this.gapMs = opts.gapMs ?? 400;
    this.maxRuns = opts.maxRuns ?? 500;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t));
  }

  push(frame: F): void {
    const seq = sequenceOf(frame);
    if (!seq) { this.deliver(frame); return; }
    let run = this.runs.get(seq.key);
    if (!run) {
      run = { next: null, held: new Map(), timer: null };
      this.runs.set(seq.key, run);
      while (this.runs.size > this.maxRuns) {
        const [oldestKey, oldest] = this.runs.entries().next().value as [string, RunState];
        this.flush(oldestKey, oldest);
        this.runs.delete(oldestKey);
      }
    }
    // The first frame of a run that starts at 1 sets the pace; a first frame
    // numbered later (joined mid-run, or an earlier one is still in flight)
    // waits for the gap like any other.
    if (run.next === null && seq.runSeq === 1) run.next = 1;
    if (run.next !== null && seq.runSeq < run.next) { this.deliver(frame); return; }
    if (run.next !== null && seq.runSeq === run.next) {
      this.deliver(frame);
      run.next += 1;
      this.drain(run);
      return;
    }
    if (!run.held.has(seq.runSeq)) { run.held.set(seq.runSeq, frame); this.reordered += 1; }
    if (!run.timer) run.timer = this.setTimer(() => { run!.timer = null; this.flush(seq.key, run!); }, this.gapMs);
  }

  /** Release every held frame now (e.g. on unmount). */
  flushAll(): void {
    for (const [key, run] of this.runs) this.flush(key, run);
  }

  private drain(run: RunState): void {
    while (run.next !== null && run.held.has(run.next)) {
      const frame = run.held.get(run.next)!;
      run.held.delete(run.next);
      this.deliver(frame as F);
      run.next += 1;
    }
    if (run.held.size === 0 && run.timer) { this.clearTimer(run.timer); run.timer = null; }
  }

  private flush(_key: string, run: RunState): void {
    if (run.timer) { this.clearTimer(run.timer); run.timer = null; }
    if (run.held.size === 0) return;
    const numbers = [...run.held.keys()].sort((a, b) => a - b);
    this.gapsTimedOut += numbers.length;
    for (const n of numbers) {
      this.deliver(run.held.get(n) as F);
      run.held.delete(n);
    }
    run.next = numbers[numbers.length - 1]! + 1;
  }
}
