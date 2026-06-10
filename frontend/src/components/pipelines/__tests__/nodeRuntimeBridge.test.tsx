// frontend/src/components/pipelines/__tests__/nodeRuntimeBridge.test.tsx
//
// End-to-end (component-level) proof of the ui-components host-injection
// seam (ui-components v2.34.0 PipelineNodeRuntimeProvider) wired through
// gateway's NodeRuntimeBridge:
//
//   gateway EventStream → gateway PipelineRunsProvider (runs map fold)
//     → NodeRuntimeBridge (PipelineNodeRuntimeValue)
//       → ui-components-imported node face (GenerateNode / VisionNode)
//
// Before the bridge (gateway commit 74e4c308's recorded gap), every
// ui-components-imported node rendered liveStep=null — faces frozen at
// 'idle' during live runs. These tests seed the gateway store via the same
// event-dispatch harness as contexts.test.tsx and assert the node faces
// light up.
//
// Framework: Vitest + @testing-library/react.

import React, { useRef } from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, render, type RenderResult } from '@testing-library/react';
import { ReactFlowProvider, type NodeProps } from '@xyflow/react';
import {
  GenerateNode,
  VisionNode,
  PipelineEditorServicesProvider,
} from '@connorhoehn/ui-components/pipelines';

// Gateway retry machinery hits the platform-api — mock the API module so
// the retry test can assert the bridge routed the click into gateway code.
vi.mock('../../../api/pipelineRetry', () => ({
  retryFromNode: vi.fn().mockResolvedValue({ newRunId: 'r-new' }),
}));

import { retryFromNode } from '../../../api/pipelineRetry';
import {
  EventStreamProvider,
  useEventStreamContext,
  type EventStreamValue,
} from '../context/EventStreamContext';
import { PipelineRunsProvider } from '../context/PipelineRunsContext';
import { NodeRuntimeBridge } from '../context/NodeRuntimeBridge';
import { IdentityProvider } from '../../../contexts/IdentityContext';
import { WebSocketProvider } from '../../../contexts/WebSocketContext';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** Captures the EventStream dispatcher from inside the provider tree. */
function StreamTap({ streamRef }: { streamRef: React.MutableRefObject<EventStreamValue | null> }) {
  streamRef.current = useEventStreamContext();
  return null;
}

function baseNodeProps(id: string) {
  return {
    id,
    type: 'stub',
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: true,
    selected: false,
    draggable: true,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
}

interface Harness {
  view: RenderResult;
  dispatch: (type: string, payload: Record<string, unknown>) => void;
}

/**
 * Renders a ui-components-imported node inside the REAL gateway provider
 * stack (EventStream → PipelineRunsProvider → NodeRuntimeBridge), mirroring
 * how PipelineEditorPage mounts the canvas. `withBridge: false` is the
 * control: same tree minus the bridge, proving the bridge is what carries
 * live state.
 */
function renderNodeWithGatewayStore(
  Component: React.ComponentType<NodeProps<never>>,
  nodeId: string,
  data: Record<string, unknown>,
  { withBridge = true }: { withBridge?: boolean } = {},
): Harness {
  const streamRef: React.MutableRefObject<EventStreamValue | null> = { current: null };
  const props = { ...baseNodeProps(nodeId), data } as unknown as NodeProps<never>;

  const node = (
    <PipelineEditorServicesProvider
      services={{
        getImageUrl: (imageId: string) => `/img/${imageId}`,
        uploadImage: () => Promise.reject(new Error('not under test')),
      }}
    >
      <ReactFlowProvider>
        <Component {...props} />
      </ReactFlowProvider>
    </PipelineEditorServicesProvider>
  );

  const view = render(
    <IdentityProvider
      value={{
        userId: 'test-user',
        displayName: 'Test User',
        userEmail: 'test@example.com',
        idToken: 'test-token',
        onSignOut: () => {},
      }}
    >
      <WebSocketProvider
        value={{
          connectionState: 'disconnected',
          sendMessage: vi.fn(),
          onMessage: vi.fn(() => () => {}),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ws: {} as any,
          clientId: null,
          sessionToken: null,
        }}
      >
        <EventStreamProvider>
          <PipelineRunsProvider>
            <StreamTap streamRef={streamRef} />
            {withBridge ? <NodeRuntimeBridge>{node}</NodeRuntimeBridge> : node}
          </PipelineRunsProvider>
        </EventStreamProvider>
      </WebSocketProvider>
    </IdentityProvider>,
  );

  return {
    view,
    dispatch: (type, payload) => {
      act(() => {
        streamRef.current!.dispatch(type, payload);
      });
    },
  };
}

function startRunWithStep(h: Harness, nodeId: string, runId = 'r1') {
  h.dispatch('pipeline.run.started', {
    runId,
    pipelineId: 'p1',
    triggeredBy: { userId: 'tester', triggerType: 'manual', payload: {} },
    at: '2026-06-10T00:00:00.000Z',
  });
  h.dispatch('pipeline.step.started', {
    runId,
    stepId: nodeId,
    nodeType: 'image:generate',
    at: '2026-06-10T00:00:01.000Z',
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('NodeRuntimeBridge — ui-components nodes read gateway live run state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('GenerateNode face goes running + shows synthesizing preview from gateway store', () => {
    const h = renderNodeWithGatewayStore(
      GenerateNode as unknown as React.ComponentType<NodeProps<never>>,
      'gen-1',
      { type: 'image:generate', prompt: 'a lighthouse at dusk' },
    );

    // Pre-run: idle face, placeholder body, no preview.
    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('idle');
    expect(h.view.queryByTestId('generative-image-preview')).toBeNull();

    startRunWithStep(h, 'gen-1');

    // Live: step running with no images yet → synthesizing preview.
    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('running');
    const preview = h.view.getByTestId('generative-image-preview');
    expect(preview.getAttribute('data-status')).toBe('synthesizing');

    // Completion folds back into the face through the same seam.
    h.dispatch('pipeline.step.image.produced', {
      runId: 'r1',
      stepId: 'gen-1',
      imageId: 'img-9',
      width: 64,
      height: 64,
      mimeType: 'image/png',
      at: '2026-06-10T00:00:02.000Z',
    });
    h.dispatch('pipeline.step.completed', {
      runId: 'r1',
      stepId: 'gen-1',
      durationMs: 1200,
      output: {},
      at: '2026-06-10T00:00:03.000Z',
    });
    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('completed');
    expect(
      h.view.getByTestId('generative-image-preview').getAttribute('data-status'),
    ).toBe('done');
  });

  test('control: without the bridge the same node stays frozen at idle (the 74e4c308 gap)', () => {
    const h = renderNodeWithGatewayStore(
      GenerateNode as unknown as React.ComponentType<NodeProps<never>>,
      'gen-1',
      { type: 'image:generate', prompt: 'a lighthouse at dusk' },
      { withBridge: false },
    );

    startRunWithStep(h, 'gen-1');

    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('idle');
    expect(h.view.queryByTestId('generative-image-preview')).toBeNull();
  });

  test('VisionNode streams the gateway vision slot (analyzed-optional drift normalized)', () => {
    const h = renderNodeWithGatewayStore(
      VisionNode as unknown as React.ComponentType<NodeProps<never>>,
      'vis-1',
      { type: 'image:vision-analyze', userPrompt: 'describe the scene' },
    );

    startRunWithStep(h, 'vis-1');
    h.dispatch('pipeline.image.vision.started', {
      runId: 'r1',
      stepId: 'vis-1',
      imageId: 'img-1',
      visionModel: 'claude-sonnet-4-6',
      hasSchema: false,
      at: '2026-06-10T00:00:01.500Z',
    });
    h.dispatch('pipeline.image.vision.token', {
      runId: 'r1',
      stepId: 'vis-1',
      delta: 'A foggy ',
      seq: 1,
      at: '2026-06-10T00:00:01.700Z',
    });

    // Gateway's vision slot has no `analyzed` yet (optional field) — the
    // bridge normalizes it to false, which the VisionNode footer reads as
    // "streaming" (tokensSeen > 0 && !analyzed). Without the normalization
    // the value would not typecheck against ui-components' required field.
    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('running');
    expect(h.view.getByRole('button', { name: /Streaming/ })).toBeInTheDocument();
    expect(h.view.getByText('· streaming…')).toBeInTheDocument();
  });

  test('retry from a failed ui-components node routes into gateway retry machinery', async () => {
    const h = renderNodeWithGatewayStore(
      VisionNode as unknown as React.ComponentType<NodeProps<never>>,
      'vis-1',
      { type: 'image:vision-analyze', userPrompt: 'describe the scene' },
    );

    startRunWithStep(h, 'vis-1');
    h.dispatch('pipeline.step.failed', {
      runId: 'r1',
      stepId: 'vis-1',
      error: 'boom',
      at: '2026-06-10T00:00:02.000Z',
    });
    h.dispatch('pipeline.run.failed', {
      runId: 'r1',
      error: { nodeId: 'vis-1', message: 'boom' },
      at: '2026-06-10T00:00:02.100Z',
    });

    expect(
      h.view.container.querySelector('[data-node-state]')?.getAttribute('data-node-state'),
    ).toBe('failed');

    // BaseNode surfaces a retry affordance when onRetry is wired — which
    // only happens because useRetryFromStep() resolved the bridge's
    // gateway-backed handler.
    const retryBtn = h.view.getByRole('button', { name: /retry/i });
    await act(async () => {
      retryBtn.click();
    });

    expect(retryFromNode).toHaveBeenCalledWith('p1', 'r1', 'vis-1');
  });
});
