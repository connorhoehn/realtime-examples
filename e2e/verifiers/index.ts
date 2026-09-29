// e2e/verifiers/index.ts
//
// Barrel for backend-state verifier helpers used by e2e tests.
// Each verifier owns one substrate:
//   - SfuVerifier   — LVS SFU admin/channel API
//   - DdbVerifier   — DynamoDB-local (gateway + platform-api tables)
//   - RedisVerifier — shared Redis (quota, room, presence, cross-node)

export {
  SfuVerifier,
  type SfuVerifierOptions,
  type ChannelSummary,
  type ChannelState,
  type ChannelLiveState,
  type ChannelProducer,
  type ChannelConsumer,
  type RecordingHandle,
  type SfuStats,
  type ChannelMedia,
} from './sfuVerifier';

export {
  DdbVerifier,
  type DdbVerifierOptions,
  type HangoutRoom,
  type CallRecording,
} from './ddbVerifier';

export {
  RedisVerifier,
  type RedisVerifierOptions,
  type PresenceRegistryEntry,
} from './redisVerifier';

export {
  sampleVideoFrame,
  waitForRenderedFrame,
  expectVideoIsRendering,
  DEFAULT_VARIANCE_THRESHOLD,
  type FramePixelStats,
  type SampleOptions,
  type WaitForRenderedFrameOptions,
} from './videoFrameVerifier';
