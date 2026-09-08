/**
 * @vitest-environment jsdom
 */
// The write side of the cross-document task lane.
//
// Assigning somebody used to write ONE field — `onUpdate({ assignee:
// user.displayName })` — while `GET /api/items/mine` queried by the caller's
// Cognito sub. The two halves never agreed on what a person is called, so no
// assigned item was ever findable by its assignee.
//
// These tests pin the shape that fixes it: the picker writes BOTH the label
// that renders and the identity the query is keyed on, and the identity is
// normalised into the auth-subject namespace (`alice` → `dev-alice`) because
// that is what the token's `sub` looks like. A test that only checked "an id
// is written" would pass on the bare directory id and still find nothing.

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import TaskItemRow from '../TaskItemRow';
import type { TaskItem } from '../../../types/document';
import { DEV_USERS } from '../../../data/userDirectory';

const ITEM: TaskItem = {
  id: 'item-1',
  text: 'Confirm the launch date',
  status: 'pending',
  assignee: '',
  ackedBy: '',
  ackedAt: '',
  priority: 'medium',
  notes: '',
};

function mount(over: Partial<TaskItem> = {}) {
  const onUpdate = vi.fn();
  render(
    <TaskItemRow
      item={{ ...ITEM, ...over }}
      editable
      onUpdate={onUpdate}
      onRemove={() => {}}
    />,
  );
  return onUpdate;
}

const alice = DEV_USERS.find((u) => u.displayName === 'Alice Chen')!;

describe('TaskItemRow — assigning a person', () => {
  it('writes the display name AND the auth-subject id', async () => {
    const onUpdate = mount();

    await userEvent.click(screen.getByTitle('Unassigned'));
    await userEvent.click(screen.getByText('Alice Chen'));

    expect(onUpdate).toHaveBeenCalledWith({
      assignee: 'Alice Chen',
      assigneeId: 'dev-alice',
    });
  });

  // The directory id is `alice`; the token sub is `dev-alice`. Writing the
  // bare id would look correct and still match nothing at query time.
  it('does not write the bare directory id', async () => {
    const onUpdate = mount();

    await userEvent.click(screen.getByTitle('Unassigned'));
    await userEvent.click(screen.getByText('Alice Chen'));

    expect(alice.userId).toBe('alice');
    expect(onUpdate.mock.calls[0][0].assigneeId).not.toBe('alice');
  });

  it('clears both fields when unassigning, so the item leaves the old queue', async () => {
    const onUpdate = mount({ assignee: 'Alice Chen', assigneeId: 'dev-alice' });

    await userEvent.click(screen.getByTitle('Alice Chen'));
    await userEvent.click(screen.getByText('Unassigned'));

    expect(onUpdate).toHaveBeenCalledWith({ assignee: '', assigneeId: '' });
  });

  it('still renders the human label, never the id', () => {
    mount({ assignee: 'Alice Chen', assigneeId: 'dev-alice' });

    expect(screen.getByTitle('Alice Chen')).toBeTruthy();
    expect(screen.queryByText('dev-alice')).toBeNull();
  });

  it('renders a pre-split row that has a name and no id', () => {
    mount({ assignee: 'Alice Chen' });

    expect(screen.getByTitle('Alice Chen')).toBeTruthy();
  });
});
