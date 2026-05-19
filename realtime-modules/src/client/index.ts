// realtime-modules/src/client/index.ts
//
// Editor-agnostic CRDT client surface for @connorhoehn/realtime-modules.
// Tiptap-specific code lives behind the separate `./adapters/tiptap`
// subpath so consumers using Monaco / CodeMirror / contentEditable don't
// pull in Tiptap or ProseMirror.

export { GatewayProvider } from './GatewayProvider';
export type { SendMessage } from './GatewayProvider';

export { useYjsDoc } from './useYjsDoc';
export type { UseYjsDocOptions, UseYjsDocReturn } from './useYjsDoc';

export { useCRDT } from './useCRDT';
export type { UseCRDTOptions, UseCRDTReturn } from './useCRDT';

export { useAwarenessState } from './useAwarenessState';
export type { AwarenessFields, AwarenessUpdaters } from './useAwarenessState';

export { useIdleDetector } from './useIdleDetector';
export type { UseIdleDetectorOptions, UseIdleDetectorReturn } from './useIdleDetector';

export { SharedTextEditor } from './SharedTextEditor';
export type { SharedTextEditorProps } from './SharedTextEditor';

export { useWebSocket } from './useWebSocket';
export type {
  UseWebSocketOptions,
  UseWebSocketHookReturn,
} from './useWebSocket';

export type {
  ConnectionState,
  GatewayError,
  GatewayMessage,
  UseWebSocketReturn,
} from './types';
