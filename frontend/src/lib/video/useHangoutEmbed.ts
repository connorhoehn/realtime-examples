/**
 * useHangoutEmbed — drop-in re-export of `useLVSHangout` from
 * `@connorhoehn/realtime-modules/client/video`.
 *
 * The original implementation used `@local-ivs/web-broadcast` (Stage SDK)
 * which added a participant-discovery WebSocket on top of WHIP/WHEP and
 * cost ~10s on session setup. `useLVSHangout` uses direct WHIP/WHEP
 * (same path as the LVS demo UI at /ui/) — sub-2s setup.
 *
 * @deprecated Import `useLVSHangout` from `@connorhoehn/realtime-modules/client/video`
 *             directly. This shim keeps existing consumers working during
 *             the migration; remove once HangoutOverlay/HangoutDemoPage/
 *             VideoCallPanel have all been updated.
 */

import { useLVSHangout } from '@connorhoehn/realtime-modules/client/video';
import type {
  UseLVSHangoutOptions,
  UseLVSHangoutResult,
  HangoutParticipant,
  HangoutConnectionState,
} from '@connorhoehn/realtime-modules/client/video';

export type UseHangoutEmbedOptions = UseLVSHangoutOptions;
export type UseHangoutEmbedReturn = UseLVSHangoutResult;
export type { HangoutParticipant, HangoutConnectionState };

export function useHangoutEmbed(opts: UseHangoutEmbedOptions): UseHangoutEmbedReturn {
  return useLVSHangout(opts);
}
