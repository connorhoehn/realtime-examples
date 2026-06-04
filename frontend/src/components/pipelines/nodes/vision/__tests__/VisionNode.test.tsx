// frontend/src/components/pipelines/nodes/vision/__tests__/VisionNode.test.tsx
//
// Visual coverage for the VisionNode canvas component.

import React from 'react';
import { describe, test, expect } from 'vitest';
import { render, type RenderResult } from '@testing-library/react';
import { ReactFlowProvider, type NodeProps } from '@xyflow/react';
import VisionNode from '../VisionNode';
import type { NodeExecutionState } from '../../BaseNode';

type AnyNodeComponent = React.ComponentType<NodeProps<never>>;

function baseProps(id = 'n_vision') {
  return {
    id,
    type: 'image:vision-analyze',
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: true,
    selected: false,
    draggable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    isConnectable: true,
  };
}

function renderNode(data: Record<string, unknown>, selected = false): RenderResult {
  const props = { ...baseProps(), data, selected } as unknown as NodeProps<never>;
  return render(
    <ReactFlowProvider>
      <VisionNode {...(props as NodeProps<never>)} />
    </ReactFlowProvider>,
  );
}

describe('VisionNode', () => {
  test('renders with minimal data and shows 📷 icon', () => {
    const { container, getByText } = renderNode({
      type: 'image:vision-analyze',
      userPrompt: 'Describe.',
      imageRefPath: '$.trigger.imageRef',
    });
    expect(getByText('📷')).toBeInTheDocument();
    // 1 input + 1 output.
    expect(container.querySelectorAll('.react-flow__handle.target')).toHaveLength(1);
    expect(container.querySelectorAll('.react-flow__handle.source')).toHaveLength(1);
  });

  test('subtitle includes the model + caption mode by default', () => {
    const { getByText } = renderNode({
      type: 'image:vision-analyze',
      userPrompt: 'Describe.',
      imageRefPath: '$.trigger.imageRef',
      model: 'claude-haiku-4-5-20251001',
    });
    expect(getByText(/claude-haiku-4-5-20251001.*caption/)).toBeInTheDocument();
  });

  test('subtitle flips to extract mode when outputSchema is set', () => {
    const { getByText } = renderNode({
      type: 'image:vision-analyze',
      userPrompt: 'Extract.',
      imageRefPath: '$.trigger.imageRef',
      outputSchema: { type: 'object' },
    });
    expect(getByText(/extract/)).toBeInTheDocument();
  });

  test('body shows a truncated preview of the user prompt', () => {
    const longPrompt = 'a'.repeat(200);
    const { container } = renderNode({
      type: 'image:vision-analyze',
      userPrompt: longPrompt,
      imageRefPath: '$.trigger.imageRef',
    });
    // The truncation tail (…) appears.
    expect(container.textContent).toContain('…');
  });

  test('shows "Not configured" when userPrompt is empty', () => {
    const { getByText } = renderNode({
      type: 'image:vision-analyze',
      userPrompt: '',
      imageRefPath: '$.trigger.imageRef',
    });
    expect(getByText('Not configured')).toBeInTheDocument();
  });

  test.each<NodeExecutionState>(['idle', 'running', 'completed', 'failed', 'awaiting'])(
    'applies data-state="%s"',
    (state) => {
      const { container } = renderNode({
        type: 'image:vision-analyze',
        userPrompt: 'Describe.',
        imageRefPath: '$.trigger.imageRef',
        _state: state,
      });
      const card = container.querySelector('[data-state]');
      expect(card?.getAttribute('data-state')).toBe(state);
    },
  );
});
