// @connorhoehn/realtime-modules — entry point.
//
// Feature triples (UI + backend + manifest) will be added as subpath
// exports, e.g.:
//   import { ChatManifest } from '@connorhoehn/realtime-modules/chat';
//   import { mountChatRoutes } from '@connorhoehn/realtime-modules/chat/server';
//   import { ChatPanel } from '@connorhoehn/realtime-modules/chat/client';
//
// Today this package only exposes the FeatureManifest contract that all
// future feature subpaths conform to.

export type { FeatureManifest } from './feature-manifest/types';
