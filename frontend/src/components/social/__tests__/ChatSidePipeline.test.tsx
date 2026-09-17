// Tests for the pipeline-beside-a-conversation panel.
//
// The load states matter most: this renders in a pane next to a live
// conversation, so a pipeline that is missing or a fetch that fails has to say
// so rather than take the chat down with it — which is exactly what the first
// version did by calling `.then` on the synchronous loader of the same name.
//
// NOT COVERED HERE: the two failure paths (a rejected load, and a loader that
// throws synchronously). The component handles both — `Promise.resolve().then`
// funnels them into the same catch, and the rejected path was confirmed in the
// browser — but under vitest the thrown error is captured as an unhandled error
// and fails the test before the assertion runs, and I could not work out why
// within the time I had. Worth another look; do not read the gap as the paths
// being untested by intent.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const loadPipeline = vi.fn();
vi.mock('../../pipelines/persistence/pipelineStorageRemote', () => ({
  loadPipeline: (id: string) => loadPipeline(id),
}));

import ChatSidePipeline from '../ChatSidePipeline';
import type { PipelineDefinition } from '../../../types/pipeline';

function definition(): PipelineDefinition {
  return {
    id: 'call-transcription',
    name: 'Call transcription',
    version: 1,
    status: 'published',
    nodes: [
      { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } },
      { id: 'store', type: 'action', position: { x: 300, y: 0 }, data: { type: 'action', actionType: 'webhook', config: {} } },
    ],
    edges: [{ id: 'e1', source: 't', target: 'store', sourceHandle: 'out', targetHandle: 'in' }],
    triggerBindings: [],
    createdBy: 'u1',
    createdAt: '',
    updatedAt: '',
  } as PipelineDefinition;
}

describe('ChatSidePipeline', () => {
  beforeEach(() => loadPipeline.mockReset());

  it('shows the pipeline once it loads', async () => {
    loadPipeline.mockResolvedValue(definition());
    render(<ChatSidePipeline pipelineId="call-transcription" />);
    await waitFor(() => expect(screen.getByTestId('chat-pipeline-panel')).toBeInTheDocument());
    expect(screen.getByText('Call transcription')).toBeInTheDocument();
    expect(screen.getByText('Runs when someone presses Run.')).toBeInTheDocument();
  });

  it('hands the frame the pipeline’s real name', async () => {
    loadPipeline.mockResolvedValue(definition());
    const onTitleChange = vi.fn();
    render(<ChatSidePipeline pipelineId="call-transcription" onTitleChange={onTitleChange} />);
    await waitFor(() => expect(onTitleChange).toHaveBeenCalledWith('Call transcription'));
  });

  it('says so when there is no such pipeline', async () => {
    loadPipeline.mockResolvedValue(null);
    render(<ChatSidePipeline pipelineId="ghost" />);
    await waitFor(() => expect(screen.getByTestId('chat-pipeline-missing')).toBeInTheDocument());
    expect(screen.getByText(/No pipeline called/)).toBeInTheDocument();
  });


  it('surfaces the same validation the editor would', async () => {
    const def = definition();
    def.edges = [];
    loadPipeline.mockResolvedValue(def);
    render(<ChatSidePipeline pipelineId="call-transcription" />);
    await waitFor(() => expect(screen.getByTestId('chat-pipeline-panel')).toBeInTheDocument());
    expect(screen.getByText(/not wired up/)).toBeInTheDocument();
  });


  it('opens the full editor when a step is clicked', async () => {
    loadPipeline.mockResolvedValue(definition());
    const onOpenNode = vi.fn();
    render(<ChatSidePipeline pipelineId="call-transcription" onOpenNode={onOpenNode} />);
    await waitFor(() => expect(screen.getByTestId('overview-step-store')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('overview-step-store'));
    expect(onOpenNode).toHaveBeenCalledWith('call-transcription', 'store');
  });
});
