// frontend/src/components/notifications/SocialNotifications.tsx
//
// Social / mention notification controller — extracted from AppLayout
// (Wave C3), migrated off its hand-rolled banner stack in hub#1495.
// Self-contained: subscribes to social:* + activity:event frames on the
// gateway WS and surfaces each notification through the app-wide
// @connorhoehn/ui-components <ToastProvider> (mounted in App.tsx), which
// renders the fixed top-right stack with slide-in animation, manual
// dismiss, and auto-dismiss (UXIN-04). Mention / assignment notifications
// carry an "Open" action that deep-links into the document editor section.
//
// Mounted by AppLayout inside its root container — renders nothing itself.

import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useToast } from '@connorhoehn/ui-components';
import { useWebSocketContext } from '../../contexts/WebSocketContext';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { useRooms } from '../../hooks/useRooms';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SocialNotificationType =
  | 'follow' | 'member_joined' | 'post_created' | 'mention' | 'assignment';

// Social notifications auto-dismiss after 4 seconds (UXIN-04).
const NOTIFICATION_DURATION_MS = 4000;

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export function SocialNotifications() {
  const { onMessage } = useWebSocketContext();
  const { userId, displayName, idToken } = useIdentityContext();
  const navigate = useNavigate();
  const { toast } = useToast();

  // Rooms — used only to resolve room names in member_joined / post
  // notifications. (Pre-C3 this rode AppLayout's useRooms call.)
  const { rooms } = useRooms({ idToken: idToken!, onMessage });

  // Active room — AppLayout historically tracked this but never set it
  // (always null), so the social:post-in-active-room branch never fires.
  // Preserved as a ref to keep the handler logic byte-identical.
  const activeRoomIdRef = useRef<string | null>(null);

  // Keep a ref to rooms so the notification handler can resolve names without restacking
  const roomsRef = useRef(rooms);
  useEffect(() => { roomsRef.current = rooms; }, [rooms]);

  // Stable onMessage ref for notification subscription
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);

  // Refs for notification handler (avoids stale closure in [] deps effect)
  const displayNameRef = useRef(displayName);
  useEffect(() => { displayNameRef.current = displayName; }, [displayName]);
  const userIdRef = useRef(userId);
  useEffect(() => { userIdRef.current = userId; }, [userId]);
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);

  // Mention / assignment click-through: jump to the document editor and
  // scroll the referenced section into view once it has mounted.
  const openSection = useCallback((sectionId: string) => {
    navigate('/documents');
    // Allow the doc editor view to mount before scrolling
    setTimeout(() => {
      document.getElementById(`section-${sectionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 300);
  }, [navigate]);
  const openSectionRef = useRef(openSection);
  useEffect(() => { openSectionRef.current = openSection; }, [openSection]);

  // Subscribe to social events + mention notifications
  useEffect(() => {
    const unregister = onMessageRef.current((msg) => {
      let message: string | null = null;
      let type: SocialNotificationType | null = null;
      let sectionId: string | undefined;

      if (msg.type === 'social:member_joined') {
        const payload = msg.payload as { userId?: string; roomId?: string } | undefined;
        const roomName = roomsRef.current.find(r => r.roomId === payload?.roomId)?.name ?? 'a room';
        const who = payload?.userId?.slice(0, 8) ?? 'Someone';
        message = `${who} joined ${roomName}`;
        type = 'member_joined';
      } else if (msg.type === 'social:post') {
        const payload = msg.payload as { roomId?: string } | undefined;
        if (payload?.roomId === activeRoomIdRef.current) {
          const roomName = roomsRef.current.find(r => r.roomId === payload.roomId)?.name ?? 'this room';
          message = `New post in ${roomName}`;
          type = 'post_created';
        }
      } else if (msg.type === 'activity:event') {
        const payload = msg.payload as {
          eventType?: string;
          detail?: {
            mentionedNames?: string[];
            sectionId?: string;
            sectionTitle?: string;
            documentTitle?: string;
            authorName?: string;
          };
          userId?: string;
        } | undefined;

        if (
          payload?.eventType === 'doc.mention' &&
          payload.userId !== userIdRef.current &&
          Array.isArray(payload.detail?.mentionedNames) &&
          payload.detail!.mentionedNames.some(
            name => name.toLowerCase() === displayNameRef.current.toLowerCase()
          )
        ) {
          const author = payload.detail!.authorName ?? 'Someone';
          // A canvas document has no sections, and the publisher sends
          // `sectionTitle: ''` for one — which `??` happily accepts, because
          // an empty string is not nullish. The notification then read
          // "Ana mentioned you in " with a dangling preposition. Naming the
          // DOCUMENT is also the more useful answer: "in Q3 Plan" tells you
          // where to go, "in a section" does not.
          const where =
            payload.detail!.sectionTitle?.trim() ||
            payload.detail!.documentTitle?.trim() ||
            'a document';
          message = `${author} mentioned you in ${where}`;
          type = 'mention';
          sectionId = payload.detail!.sectionId;
        }
      }

      // Handle item assignment notifications
      if (!message && msg.type === 'social:post') {
        const payload = msg.payload as Record<string, unknown> | undefined;
        if (payload) {
          const postType = payload.type as string | undefined;
          if (postType === 'section:item:created' || postType === 'section:item:updated') {
            const item = payload.item as { assignee?: string } | undefined;
            const updates = payload.updates as { assignee?: string } | undefined;
            const assignee = item?.assignee ?? updates?.assignee;

            if (assignee && assignee === userIdRef.current) {
              message = 'You were assigned an action item';
              type = 'assignment';
              sectionId = payload.sectionId as string | undefined;
            }
          }
        }
      }

      if (message && type) {
        const targetSectionId =
          (type === 'mention' || type === 'assignment') ? sectionId : undefined;
        toastRef.current(message, {
          type: 'info',
          durationMs: NOTIFICATION_DURATION_MS,
          ...(targetSectionId
            ? {
                actionLabel: 'Open',
                onAction: () => openSectionRef.current(targetSectionId),
              }
            : {}),
        });
      }
    });
    return unregister;
  }, []);

  return null;
}
