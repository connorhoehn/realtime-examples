/**
 * @connorhoehn/realtime-modules/agent-streaming — barrel export.
 *
 * Server-side emitter for AG-UI v0.1.x. Pairs with
 * `@connorhoehnslalom/ui-components/agents` on the client.
 */

import type { FeatureManifest } from '../feature-manifest/types';

export type {
  AgentStream,
  AgUiEvent,
  AgUiEventType,
  AgUiRole,
  JsonPatchOp,
  // Lifecycle
  RunStartedEvent,
  RunFinishedEvent,
  RunErrorEvent,
  StepStartedEvent,
  StepFinishedEvent,
  // Text — verbose
  TextMessageStartEvent,
  TextMessageContentEvent,
  TextMessageEndEvent,
  TextMessageChunkEvent,
  // Tool calls
  ToolCallStartEvent,
  ToolCallArgsEvent,
  ToolCallEndEvent,
  ToolCallResultEvent,
  ToolCallChunkEvent,
  // State
  StateSnapshotEvent,
  StateDeltaEvent,
  MessagesSnapshotEvent,
  // Activity
  ActivitySnapshotEvent,
  ActivityDeltaEvent,
  // Reasoning
  ReasoningMessageStartEvent,
  ReasoningMessageContentEvent,
  ReasoningMessageEndEvent,
  ReasoningMessageChunkEvent,
  ReasoningStartEvent,
  ReasoningEndEvent,
  ReasoningEncryptedValueEvent,
  // Extensions
  CustomEvent,
  RawEvent,
  MetaEvent,
} from './types';

export { AgentStreamImpl, validateJsonPatch } from './AgentStream';
export type { StreamSink, AgentStreamOptions } from './AgentStream';

export {
  createAgentStream,
  type CreateAgentStreamOptions,
} from './createAgentStream';

export {
  agentStreamMiddleware,
  type AgentStreamHandler,
  type AgentStreamMiddlewareOptions,
} from './agentStreamMiddleware';

/**
 * FeatureManifest for the agent-streaming feature. Consumers (gateway,
 * OrgIQ middleware, etc.) declare this in their feature registry to
 * advertise the route + env-var contract.
 */
export const AgentStreamingManifest: FeatureManifest = {
  name: 'agent-streaming',
  version: '0.1.0',
  envVars: {
    AGENT_STREAM_HEARTBEAT_MS: {
      required: false,
      default: '25000',
      description:
        'SSE heartbeat interval in milliseconds. Lower to keep aggressive proxies alive.',
    },
  },
  channels: [],
  dependencies: [],
};
