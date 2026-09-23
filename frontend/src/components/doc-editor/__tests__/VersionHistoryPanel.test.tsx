// Covers the two dialogs that replaced window.prompt / window.confirm in the
// version-history sidebar: naming a version, and restoring one.

import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { VersionEntry, SnapshotSection } from '../../../hooks/useVersionHistory';
import VersionHistoryPanel from '../VersionHistoryPanel';

const RESTORE_TS = Date.UTC(2026, 0, 15, 12, 0, 0);

const currentSections: SnapshotSection[] = [
  { id: 'sec-1', type: 'text', title: 'Overview', textContent: 'hello', items: [] },
];

const versions: VersionEntry[] = [
  {
    timestamp: RESTORE_TS,
    age: 60_000,
    name: 'Draft 1',
    type: 'manual',
  } as VersionEntry,
];

function renderPanel(overrides: Partial<React.ComponentProps<typeof VersionHistoryPanel>> = {}) {
  const props = {
    versions,
    loading: false,
    previewTimestamp: null,
    onFetch: vi.fn(),
    onPreview: vi.fn(),
    onClearPreview: vi.fn(),
    onClose: vi.fn(),
    onSaveVersion: vi.fn(),
    onCompare: vi.fn(),
    onClearCompare: vi.fn(),
    compareSections: null,
    compareTimestamp: null,
    currentSections,
    onRestore: vi.fn(),
    ...overrides,
  };
  render(<VersionHistoryPanel {...props} />);
  return props;
}

describe('VersionHistoryPanel — name-a-version dialog', () => {
  test('opens instead of calling window.prompt, and says what is being named', () => {
    const promptSpy = vi.spyOn(window, 'prompt');
    renderPanel();

    fireEvent.click(screen.getByText('Save Version'));

    expect(promptSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Name this version')).toBeInTheDocument();
    expect(screen.getByTestId('version-name-target')).toHaveTextContent('right now');
    expect(screen.getByTestId('version-name-target')).toHaveTextContent('1 section');
    promptSpy.mockRestore();
  });

  test('an empty or whitespace-only name cannot be submitted', () => {
    const { onSaveVersion } = renderPanel();

    fireEvent.click(screen.getByText('Save Version'));
    const confirm = screen.getByTestId('confirm-dialog-confirm');

    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByTestId('version-name-input'), { target: { value: '   ' } });
    expect(confirm).toBeDisabled();

    // Even forcing the click through must not create an unnamed version.
    fireEvent.click(confirm);
    expect(onSaveVersion).not.toHaveBeenCalled();
  });

  test('a valid name enables the verb button and saves trimmed', () => {
    const { onSaveVersion } = renderPanel();

    fireEvent.click(screen.getByText('Save Version'));
    fireEvent.change(screen.getByTestId('version-name-input'), {
      target: { value: '  Ready for legal  ' },
    });

    const confirm = screen.getByTestId('confirm-dialog-confirm');
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveTextContent('Save version');

    fireEvent.click(confirm);

    expect(onSaveVersion).toHaveBeenCalledWith('Ready for legal');
    expect(screen.queryByText('Name this version')).not.toBeInTheDocument();
  });

  test('Enter in the input submits', () => {
    const { onSaveVersion } = renderPanel();

    fireEvent.click(screen.getByText('Save Version'));
    const input = screen.getByTestId('version-name-input');
    fireEvent.change(input, { target: { value: 'Post-review' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSaveVersion).toHaveBeenCalledWith('Post-review');
  });

  test('Enter with an empty name does nothing', () => {
    const { onSaveVersion } = renderPanel();

    fireEvent.click(screen.getByText('Save Version'));
    fireEvent.keyDown(screen.getByTestId('version-name-input'), { key: 'Enter' });

    expect(onSaveVersion).not.toHaveBeenCalled();
    expect(screen.getByText('Name this version')).toBeInTheDocument();
  });

  test('cancelling saves nothing', () => {
    const { onSaveVersion } = renderPanel();

    fireEvent.click(screen.getByText('Save Version'));
    fireEvent.change(screen.getByTestId('version-name-input'), { target: { value: 'Scrapped' } });
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));

    expect(onSaveVersion).not.toHaveBeenCalled();
    expect(screen.queryByText('Name this version')).not.toBeInTheDocument();
  });
});

describe('VersionHistoryPanel — restore dialog', () => {
  const restoreProps = { compareTimestamp: RESTORE_TS, compareSections: [] as SnapshotSection[] };

  test('confirming restores the compared timestamp and clears the diff', () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const { onRestore, onClearCompare } = renderPanel(restoreProps);

    fireEvent.click(screen.getByText('Restore this version'));

    expect(confirmSpy).not.toHaveBeenCalled();
    // The body has to name the cost to the CURRENT content, not just the action.
    expect(screen.getByText(/current content is replaced for everyone/i)).toBeInTheDocument();
    expect(screen.getByText(/Before restore/)).toBeInTheDocument();

    const confirm = screen.getByTestId('confirm-dialog-confirm');
    expect(confirm).toHaveTextContent('Restore version');
    fireEvent.click(confirm);

    expect(onRestore).toHaveBeenCalledWith(RESTORE_TS);
    expect(onClearCompare).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  test('cancelling restores nothing', () => {
    const { onRestore } = renderPanel(restoreProps);

    fireEvent.click(screen.getByText('Restore this version'));
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));

    expect(onRestore).not.toHaveBeenCalled();
  });

  test('the destructive-side button is not what receives focus', () => {
    renderPanel(restoreProps);
    fireEvent.click(screen.getByText('Restore this version'));

    expect(document.activeElement).not.toBe(screen.getByTestId('confirm-dialog-confirm'));
  });
});

describe('VersionHistoryPanel — docked (the page editor Versions tab)', () => {
  test('renders inline, not as an overlay', () => {
    renderPanel({ docked: true });
    expect(screen.getByTestId('version-history-docked')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
