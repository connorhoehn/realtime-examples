// src/realtime-fanout/notification/index.ts
//
// Public surface of the gateway-side notification module.

export { NotificationService } from './NotificationService';
export type { NotificationServiceOpts } from './NotificationService';
export { createNotificationAuthorize, createNotificationAdmit, NOTIFICATION_ACTIONS } from './access';
export type { NotificationAccessRouter } from './access';
export { RedisNotificationStore } from './RedisNotificationStore';
export type { NotificationRedisClient } from './RedisNotificationStore';
export {
    isNotifyRoute,
    handleNotifyRoute,
} from './notify-route';
export type {
    NotifyRouteDeps,
    NotifyRouteService,
} from './notify-route';
export {
    NOTIFICATION_MAX_PER_USER,
    NOTIFICATION_TTL_SEC,
} from './constants';
export type {
    NotificationRecord,
    NotificationInput,
    NotificationType,
    NotificationFrame,
    NotificationNewFrame,
    NotificationReadFrame,
    NotificationBulkUpdateFrame,
    NotificationMessageRouter,
    NotificationLogger,
} from './types';
