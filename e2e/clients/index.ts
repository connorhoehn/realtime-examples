// e2e/clients/index.ts
//
// Barrel re-export of all REST + WS client primitives so scenario tests
// import from one stable path:
//   import { createRestClient, WsClient, RestClientError } from '../clients';

export {
  createRestClient,
  RestClientError,
  type RestClient,
  type RestClientOptions,
  type RestClientBaseUrls,
  type Room,
  type CreateRoomInput,
  type JoinRoomResult,
  type RoomMember,
  type PresenceUser,
  type RoomsSubClient,
  type RoomMemberSubClient,
  type VideoSessionsSubClient,
  type RecordingsSubClient,
  type PresenceSubClient,
  type AdminSubClient,
  type AdminRoomsSubClient,
  type AdminHealthSubClient,
  type AdminQuotasSubClient,
} from './restClient';

export {
  WsClient,
  type GatewayMessage,
  type WsClientConnectOptions,
  type WsClientFromUserOptions,
  type CallInvitePayload,
  type CallAcceptPayload,
  type CallDeclinePayload,
  type CallEndPayload,
  type CallParticipantStatePayload,
  type PresenceSetPayload,
} from './wsClient';
