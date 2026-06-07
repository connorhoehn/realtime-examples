// frontend/src/components/pipelines/__tests__/PipelineEditorKeybindings.test.tsx
//
// Unit coverage for `useEditorKeybindings` — the centralized keyboard handler
// that the PipelineEditorPage installs at the window level.
//
// Asserts the author-facing contract:
//   ⌘/Ctrl + S      → save
//   ⌘/Ctrl + Enter  → run
//   ⌘/Ctrl + .      → cancelRun
//   ⌘/Ctrl + Z      → undo
//   ⌘/Ctrl + ⇧ + Z  → redo
//   Escape          → deselectNode (which is what closes ConfigPanel,
//                     since the editor only mounts it when a node is selected)
//
// Plus the negative case: none of the shortcuts fire when the keydown
// originates inside an <input>, <textarea>, <select>, or contenteditable
// element. This is critical — authors must be able to type "save" into a
// prompt field without their pipeline saving on every keystroke.

import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';

import { useEditorKeybindings } from '../canvas/useEditorKeybindings';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface HarnessHandlers {
  save: ReturnType<typeof vi.fn>;
  runPipeline: ReturnType<typeof vi.fn>;
  cancelRun: ReturnType<typeof vi.fn>;
  deselectNode: ReturnType<typeof vi.fn>;
  undo: ReturnType<typeof vi.fn>;
  redo: ReturnType<typeof vi.fn>;
  onAfterSave: ReturnType<typeof vi.fn>;
}

function makeHandlers(): HarnessHandlers {
  return {
    save: vi.fn(),
    runPipeline: vi.fn(),
    cancelRun: vi.fn(),
    deselectNode: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    onAfterSave: vi.fn(),
  };
}

function Harness({ handlers }: { handlers: HarnessHandlers }) {
  useEditorKeybindings(handlers);
  // Render a few editable surfaces so we can drive keydowns at them.
  return (
    <div>
      <input data-testid="kbd-input" />
      <textarea data-testid="kbd-textarea" />
      <select data-testid="kbd-select">
        <option>x</option>
      </select>
      <div data-testid="kbd-contenteditable" contentEditable suppressContentEditableWarning>
        text
      </div>
    </div>
  );
}

function dispatchWindowKey(key: string, init: Partial<KeyboardEventInit> = {}) {
  // The hook installs onto `window`, so we dispatch there to match runtime.
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ...init, bubbles: true }));
  });
}

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useEditorKeybindings', () => {
  test('⌘+S calls save and onAfterSave', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('s', { metaKey: true });

    expect(handlers.save).toHaveBeenCalledTimes(1);
    expect(handlers.onAfterSave).toHaveBeenCalledTimes(1);
  });

  test('Ctrl+S also calls save (linux / windows path)', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('s', { ctrlKey: true });

    expect(handlers.save).toHaveBeenCalledTimes(1);
  });

  test('⌘+Enter calls runPipeline', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('Enter', { metaKey: true });

    expect(handlers.runPipeline).toHaveBeenCalledTimes(1);
  });

  test('Ctrl+Enter calls runPipeline', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('Enter', { ctrlKey: true });

    expect(handlers.runPipeline).toHaveBeenCalledTimes(1);
  });

  test('⌘+. calls cancelRun', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('.', { metaKey: true });

    expect(handlers.cancelRun).toHaveBeenCalledTimes(1);
  });

  test('⌘+Z calls undo; ⌘+Shift+Z calls redo (not undo)', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('z', { metaKey: true });
    expect(handlers.undo).toHaveBeenCalledTimes(1);
    expect(handlers.redo).not.toHaveBeenCalled();

    dispatchWindowKey('z', { metaKey: true, shiftKey: true });
    expect(handlers.redo).toHaveBeenCalledTimes(1);
    expect(handlers.undo).toHaveBeenCalledTimes(1); // unchanged
  });

  test('Escape calls deselectNode (which is what closes the ConfigPanel)', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('Escape');

    expect(handlers.deselectNode).toHaveBeenCalledTimes(1);
  });

  test('plain "s" (no modifier) does NOT trigger save', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('s');

    expect(handlers.save).not.toHaveBeenCalled();
  });

  test('plain Enter (no modifier) does NOT trigger run', () => {
    const handlers = makeHandlers();
    render(<Harness handlers={handlers} />);

    dispatchWindowKey('Enter');

    expect(handlers.runPipeline).not.toHaveBeenCalled();
  });

  // ── Editable-target bail (the critical safety case) ────────────────────

  test('keydown inside an <input> does NOT fire shortcuts', () => {
    const handlers = makeHandlers();
    const { getByTestId } = render(<Harness handlers={handlers} />);
    const input = getByTestId('kbd-input');

    fireEvent.keyDown(input, { key: 's', metaKey: true, bubbles: true });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true, bubbles: true });
    fireEvent.keyDown(input, { key: 'Escape', bubbles: true });

    expect(handlers.save).not.toHaveBeenCalled();
    expect(handlers.runPipeline).not.toHaveBeenCalled();
    expect(handlers.deselectNode).not.toHaveBeenCalled();
  });

  test('keydown inside a <textarea> does NOT fire shortcuts', () => {
    const handlers = makeHandlers();
    const { getByTestId } = render(<Harness handlers={handlers} />);
    const textarea = getByTestId('kbd-textarea');

    fireEvent.keyDown(textarea, { key: 's', metaKey: true, bubbles: true });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true, bubbles: true });
    fireEvent.keyDown(textarea, { key: 'Escape', bubbles: true });

    expect(handlers.save).not.toHaveBeenCalled();
    expect(handlers.runPipeline).not.toHaveBeenCalled();
    expect(handlers.deselectNode).not.toHaveBeenCalled();
  });

  test('keydown inside a contenteditable does NOT fire shortcuts', () => {
    const handlers = makeHandlers();
    const { getByTestId } = render(<Harness handlers={handlers} />);
    const ce = getByTestId('kbd-contenteditable');
    // jsdom does NOT compute `isContentEditable` from the attribute, so we
    // shim it onto the element to mirror the real-browser shape that the
    // production guard (`target.isContentEditable`) reads at runtime.
    Object.defineProperty(ce, 'isContentEditable', { value: true, configurable: true });

    fireEvent.keyDown(ce, { key: 's', metaKey: true, bubbles: true });
    fireEvent.keyDown(ce, { key: 'Enter', metaKey: true, bubbles: true });
    fireEvent.keyDown(ce, { key: 'Escape', bubbles: true });

    expect(handlers.save).not.toHaveBeenCalled();
    expect(handlers.runPipeline).not.toHaveBeenCalled();
    expect(handlers.deselectNode).not.toHaveBeenCalled();
  });

  test('listener is removed on unmount', () => {
    const handlers = makeHandlers();
    const { unmount } = render(<Harness handlers={handlers} />);

    dispatchWindowKey('s', { metaKey: true });
    expect(handlers.save).toHaveBeenCalledTimes(1);

    unmount();

    dispatchWindowKey('s', { metaKey: true });
    expect(handlers.save).toHaveBeenCalledTimes(1); // unchanged
  });
});
