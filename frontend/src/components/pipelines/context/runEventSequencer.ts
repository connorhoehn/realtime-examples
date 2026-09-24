// NFR #170 / Loop 30 (#184): a run's progress frames are released in the
// platform's `runSeq` order by the one shared sequencer in realtime-modules
// (holds only across a real gap, adaptive wait capped at 150 ms, synthesizes
// `run.started` when a step beats it, asks the host to re-read the run on a
// gap it gave up on). Re-exported so existing imports keep working.
export {
  RunEventSequencer,
  synthesizeRunStarted,
} from '@connorhoehn/realtime-modules/client/pipelines';
export type {
  SequencedFrame,
  RunSequenceGap,
  RunEventSequencerOptions,
} from '@connorhoehn/realtime-modules/client/pipelines';
