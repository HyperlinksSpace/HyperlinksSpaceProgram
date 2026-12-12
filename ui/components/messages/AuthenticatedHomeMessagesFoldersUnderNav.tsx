import { useMemo, useSyncExternalStore } from "react";

import { useMessagesChatListFoldersOptional } from "../../messages/MessagesChatListFoldersContext";
import {
  getTelegramTotalUnread,
  subscribeTelegramTotalUnread,
} from "../../messages/telegramUnreadStore";
import { MessageChatListFoldersStrip } from "./MessageChatListFoldersStrip";

/**
 * Chat folders row directly under Feed/Messages. Messages section only;
 * hidden on Feed/Tasks/… and when the account has no folders.
 */
export function AuthenticatedHomeMessagesFoldersUnderNav({
  messagesSectionActive,
}: {
  messagesSectionActive: boolean;
}) {
  const { stripItems } = useMessagesChatListFoldersOptional();
  const totalUnread = useSyncExternalStore(
    subscribeTelegramTotalUnread,
    getTelegramTotalUnread,
    getTelegramTotalUnread,
  );
  const folderBadges = useMemo(() => {
    const badges: Partial<Record<string, number>> = {};
    if (totalUnread > 0) {
      badges.all = totalUnread;
    }
    return badges;
  }, [totalUnread]);

  if (!messagesSectionActive || stripItems.length === 0) return null;

  return (
    <MessageChatListFoldersStrip
      badgeByFolderId={folderBadges}
      rulePlacement="bottom"
    />
  );
}

/** True when the under-nav folders strip will paint (so Feed/Messages can drop its bottom rule). */
export function useMessagesFoldersUnderNavVisible(messagesSectionActive: boolean): boolean {
  const { stripItems } = useMessagesChatListFoldersOptional();
  return messagesSectionActive && stripItems.length > 0;
}
