// src/realtime-fanout/notification/access.ts
//
// The authorization hooks realtime-modules 0.147 requires of NotificationService.
// Notifications are a per-user inbox, not a channel: the library stores them by
// user id and delivers to that user's own connections, so "your own inbox" is
// fixed by construction. What these hooks add is the gateway's principal and
// tenant rules, the same ones every other service gets through
// checkChannelPermission:
//
//   authorize(clientId, action)  the connection must carry an authenticated
//                                user, and the action must be one the inbox
//                                defines (markRead, markAllRead, getHistory).
//   admit(userId, record)        asked fresh for every record at every
//                                delivery. A record that names a channel owned
//                                by another organisation is withheld, and so is
//                                one for an org-less user when the channel has
//                                an owner (once real auth is in force).
//
// admit reads the recipient's organisation from that user's connections on THIS
// replica. A recipient with no local connection cannot be judged for an
// org-owned record, so it is withheld from that delivery (it stays stored and
// the next delivery asks again); records with no owning tenant are admitted.

import { deriveChannelOrg } from '../../middleware/authz-middleware';
import { skipAuthEnabled } from '../../middleware/skip-auth-guard';

/** The inbox actions NotificationService.handleAction defines. */
export const NOTIFICATION_ACTIONS: ReadonlySet<string> = new Set(['markRead', 'markAllRead', 'getHistory']);

/** The slice of MessageRouter these hooks read. */
export interface NotificationAccessRouter {
    getClientData(clientId: string): { userContext?: { userId?: unknown; orgId?: unknown } | null } | null | undefined;
    getClientsByUserId(userIds: string[], excludeClientId?: string | null): Promise<Array<{ clientId: string }>> | Array<{ clientId: string }>;
}

export function createNotificationAuthorize(router: NotificationAccessRouter) {
    return (clientId: string, action: string): boolean => {
        if (!NOTIFICATION_ACTIONS.has(action)) return false;
        const userId = router.getClientData(clientId)?.userContext?.userId;
        return typeof userId === 'string' && userId.length > 0;
    };
}

export function createNotificationAdmit(router: NotificationAccessRouter) {
    return async (userId: string, record: { channel?: string }): Promise<boolean> => {
        const channelOrg = typeof record.channel === 'string' && record.channel ? deriveChannelOrg(record.channel) : null;
        if (channelOrg === null) return true;
        const matches = await router.getClientsByUserId([userId], null);
        let known = false;
        for (const m of matches) {
            const ctx = router.getClientData(m.clientId)?.userContext;
            if (!ctx || ctx.userId !== userId) continue;
            known = true;
            const userOrg = typeof ctx.orgId === 'string' && ctx.orgId ? ctx.orgId : null;
            if (userOrg === null ? !skipAuthEnabled() : userOrg !== channelOrg) return false;
        }
        return known;
    };
}
