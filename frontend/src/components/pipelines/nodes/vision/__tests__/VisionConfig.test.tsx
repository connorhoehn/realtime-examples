// frontend/src/components/pipelines/nodes/vision/__tests__/VisionConfig.test.tsx
//
// Coverage for the right-panel config editor.

import React from 'react';
import { describe, test, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import VisionConfig from '../VisionConfig';
import type { ImageVisionAnalyzeNodeData } from '../../../../../types/pipeline';

function baseData(over: Partial<ImageVisionAnalyzeNodeData> = {}): ImageVisionAnalyzeNodeData {
  return {
    type: 'image:vision-analyze',
    userPrompt: 'Describe this.',
    imageRefPath: '$.trigger.imageRef',
    model: 'claude-sonnet-4-6',
    maxOutputTokens: 2048,
    ...over,
  };
}

describe('VisionConfig', () => {
  test('renders model dropdown with the active value selected', () => {
    const onChange = vi.fn();
    const { container } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    const select = container.querySelector<HTMLSelectElement>('select');
    expect(select?.value).toBe('claude-sonnet-4-6');
  });

  test('updating the model fires onChange with the new value', () => {
    const onChange = vi.fn();
    const { container } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    const select = container.querySelector<HTMLSelectElement>('select')!;
    fireEvent.change(select, { target: { value: 'claude-opus-4-7' } });
    expect(onChange).toHaveBeenCalledWith({ model: 'claude-opus-4-7' });
  });

  test('flags missing image ref path as an error', () => {
    const onChange = vi.fn();
    const { getByText } = render(
      <VisionConfig data={baseData({ imageRefPath: '' })} onChange={onChange} />,
    );
    expect(getByText(/Image reference path is required/)).toBeInTheDocument();
  });

  test('flags malformed image ref path (no $. prefix)', () => {
    const onChange = vi.fn();
    const { getByText } = render(
      <VisionConfig data={baseData({ imageRefPath: 'trigger.imageRef' })} onChange={onChange} />,
    );
    expect(getByText(/must start with/)).toBeInTheDocument();
  });

  test('clicking a sample chip updates imageRefPath', () => {
    const onChange = vi.fn();
    const { getByText } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    fireEvent.click(getByText('$.steps.upload.output.imageId'));
    expect(onChange).toHaveBeenCalledWith({ imageRefPath: '$.steps.upload.output.imageId' });
  });

  test('flags missing user prompt as an error', () => {
    const onChange = vi.fn();
    const { getByText } = render(
      <VisionConfig data={baseData({ userPrompt: '' })} onChange={onChange} />,
    );
    expect(getByText(/User prompt is required/)).toBeInTheDocument();
  });

  test('valid output schema clears error + fires onChange with parsed object', () => {
    const onChange = vi.fn();
    const { container } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    const textareas = container.querySelectorAll<HTMLTextAreaElement>('textarea');
    // Schema is the second textarea (first is user prompt).
    const schemaArea = textareas[1];
    fireEvent.change(schemaArea, { target: { value: '{"type":"object"}' } });
    expect(onChange).toHaveBeenCalledWith({ outputSchema: { type: 'object' } });
  });

  test('invalid output schema surfaces the parse error', () => {
    const onChange = vi.fn();
    const { container, getByText } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    const textareas = container.querySelectorAll<HTMLTextAreaElement>('textarea');
    const schemaArea = textareas[1];
    fireEvent.change(schemaArea, { target: { value: '{not json' } });
    expect(getByText(/Invalid JSON/)).toBeInTheDocument();
  });

  test('rejects schemas that are JSON but not objects (array / primitive)', () => {
    const onChange = vi.fn();
    const { container, getByText } = render(<VisionConfig data={baseData()} onChange={onChange} />);
    const textareas = container.querySelectorAll<HTMLTextAreaElement>('textarea');
    const schemaArea = textareas[1];
    fireEvent.change(schemaArea, { target: { value: '[1,2,3]' } });
    expect(getByText(/must be a JSON object/)).toBeInTheDocument();
  });

  test('empty schema text resolves to outputSchema=undefined (caption mode)', () => {
    const onChange = vi.fn();
    const { container } = render(
      <VisionConfig data={baseData({ outputSchema: { type: 'object' } })} onChange={onChange} />,
    );
    const textareas = container.querySelectorAll<HTMLTextAreaElement>('textarea');
    const schemaArea = textareas[1];
    fireEvent.change(schemaArea, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith({ outputSchema: undefined });
  });
});
