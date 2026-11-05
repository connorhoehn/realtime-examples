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
import { scrollToDocumentTarget } from '../doc-editor/canvas/scrollToDocumentTarget';
import { useNavigate } from 'react-router';
import { useToast } from '@connorhoehn/ui-components/shared';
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

  // Mention / assignment click-through: open the DOCUMENT and scroll to what
  // was referenced.
  //
  // This navigated to `/documents` — the index — and then looked for a
  // `section-<id>` element that cannot exist on a list page. The publisher has
  // always sent `documentId` alongside (DocumentEditorPage's activityPublish);
  // it was simply thrown away here, so every mention deep-link in the product
  // landed on a list and did nothing.
  //
  // Canvas documents have no sections at all, so the scroll goes through the
  // shape-agnostic helper: section anchor first, then the comment thread the
  // mention actually lives in.
  const openMention = useCallback((target: { documentId?: string; sectionId?: string; commentId?: string }) => {
    navigate(target.documentId ? `/documents/${target.documentId}` : '/documents');
    // Allow the doc editor view to mount before scrolling.
    setTimeout(() => {
      scrollToDocumentTarget({
        ...(target.sectionId ? { sectionId: target.sectionId } : {}),
        ...(target.commentId ? { commentId: target.commentId } : {}),
      });
    }, 300);
  }, [navigate]);
  const openMentionRef = useRef(openMention);
  useEffect(() => { openMentionRef.current = openMention; }, [openMention]);

  // Subscribe to social events + mention notifications
  useEffect(() => {
    const unregister = onMessageRef.current((msg) => {
      let message: string | null = null;
      let type: SocialNotificationType | null = null;
      let sectionId: string | undefined;
      let documentId: string | undefined;
      let commentId: string | undefined;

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
            documentId?: string;
            commentId?: string;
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
          documentId = payload.detail!.documentId;
          commentId = payload.detail!.commentId;
        }
      }

      // Handle item assignment notifications
      if (!message && msg.type === 'social:post') {
        const payload = msg.payload as Record<string, unknown> | undefined;
        if (payload) {
          const postType = payload.type as string | undefined;
          if (postType === 'section:item:created' || postType === 'section:item:updated') {
            // Compare the IDENTITY, not the label. `assignee` holds a display
            // name ("Alice Chen") and this is comparing against a userId, so
            // this notification could never fire for an assignment made in the
            // doc editor. `assigneeId` is the field that actually names a
            // person; the legacy field is still checked because voice work
            // items wrote a real userId into it.
            const item = payload.item as { assignee?: string; assigneeId?: string } | undefined;
            const updates = payload.updates as { assignee?: string; assigneeId?: string } | undefined;
            const assigneeId = item?.assigneeId ?? updates?.assigneeId;
            const legacyAssignee = item?.assignee ?? updates?.assignee;
            const assignee = assigneeId || legacyAssignee;

            if (assignee && assignee === userIdRef.current) {
              message = 'You were assigned an action item';
              type = 'assignment';
              sectionId = payload.sectionId as string | undefined;
              documentId = payload.documentId as string | undefined;
            }
          }
        }
      }

      if (message && type) {
        // Offered whenever ANY of the three can locate the target. Gating on
        // sectionId alone hid the action on every canvas document, which sends
        // an empty sectionId — i.e. exactly the documents this app now creates.
        const target =
          (type === 'mention' || type === 'assignment')
            ? {
                ...(documentId ? { documentId } : {}),
                ...(sectionId ? { sectionId } : {}),
                ...(commentId ? { commentId } : {}),
              }
            : {};
        const canOpen = Object.keys(target).length > 0;
        toastRef.current(message, {
          type: 'info',
          durationMs: NOTIFICATION_DURATION_MS,
          ...(canOpen
            ? {
                actionLabel: 'Open',
                onAction: () => openMentionRef.current(target),
              }
            : {}),
        });
      }
    });
    return unregister;
  }, []);

  return null;
}
