// frontend/src/hooks/useRooms.ts
//
// The library's `useRooms` (ui-components 2.359.0), pointed at this app's
// platform API. This file used to be a full copy, kept because the library
// read `import.meta.env.VITE_PLATFORM_API_URL` inlined at its OWN build (so ''
// — it never fetched for us) and required a ToastProvider. This copy's fixes
// — `channelId` derived as `room:<slug>`, create calls resolving with the
// room, the optional toast, the empty-id join guard — moved into the library,
// which also brings its own: `loadError` for the hydrate alone, a guard that
// keeps a slow members response from repainting the next room, and leaving
// the open room closes it.

import {
  useRooms as useLibraryRooms,
  type UseRoomsOptions as LibraryUseRoomsOptions,
  type UseRoomsReturn,
} from '@connorhoehn/ui-components/hooks';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type {
  RoomItem,
  RoomMemberItem,
  UseRoomsReturn,
  RoomsOnMessageFn as OnMessageFn,
} from '@connorhoehn/ui-components/hooks';

export type UseRoomsOptions = Omit<LibraryUseRoomsOptions, 'baseUrl'>;

export function useRooms(options: UseRoomsOptions): UseRoomsReturn {
  return useLibraryRooms({ ...options, baseUrl: PLATFORM_API_URL });
}
