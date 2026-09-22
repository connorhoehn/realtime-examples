import type { ComponentProps, ComponentRef } from 'react';
import { MentionDropdown as LibraryMentionDropdown } from '@connorhoehn/ui-components/doc-editor';
import type { MentionUser } from '../../hooks/useMentionUsers';

// The library's `MentionDropdown` (@connorhoehn/ui-components/doc-editor) has
// the exact same shape as the hand-rolled version this used to be: same
// props (query/users/position/onSelect/onDismiss), same portal + arrow-key +
// Enter/Tab/Escape behaviour, same `MentionUser` fields. Re-export it instead
// of maintaining a parallel implementation.

export type MentionDropdownProps = ComponentProps<typeof LibraryMentionDropdown>;
export type MentionDropdownHandle = ComponentRef<typeof LibraryMentionDropdown>;

export const MentionDropdown = LibraryMentionDropdown;

export type { MentionUser };
