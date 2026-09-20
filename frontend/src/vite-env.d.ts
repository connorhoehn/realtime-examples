/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_COGNITO_USER_POOL_ID: string;
  readonly VITE_COGNITO_CLIENT_ID: string;
  readonly VITE_WS_URL: string;
  readonly VITE_PLATFORM_API_URL: string;
  readonly VITE_PIPELINE_SOURCE: string;
  readonly VITE_DEV_BYPASS_AUTH: string;
  readonly VITE_DEV_ORGANIZATION_ID?: string;
  readonly VITE_VIDEO_ENDPOINT: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '@local-ivs/web-broadcast' {
  export class Stage {
    constructor(token: string, strategy: any);
    join(opts: { endpoint: string }): Promise<void>;
    leave(): void;
    on(event: string, handler: (...args: any[]) => void): void;
    refreshStrategy(): void;
  }

  export class LocalStageStream {
    constructor(track: MediaStreamTrack, config?: any);
    getMediaStreamTrack(): MediaStreamTrack;
    setMuted(muted: boolean): void;
    readonly isMuted: boolean;
  }

  export const StageEvents: {
    readonly STAGE_PARTICIPANT_PUBLISHED: string;
    readonly STAGE_PARTICIPANT_UNPUBLISHED: string;
    readonly STAGE_PARTICIPANT_LEFT: string;
    readonly STAGE_CONNECTION_STATE_CHANGED: string;
    readonly STAGE_PARTICIPANT_STREAMS_ADDED: string;
    readonly STAGE_PARTICIPANT_STREAMS_REMOVED: string;
  };

  export const SubscribeType: {
    readonly NONE: string;
    readonly AUDIO_ONLY: string;
    readonly AUDIO_VIDEO: string;
  };
}
