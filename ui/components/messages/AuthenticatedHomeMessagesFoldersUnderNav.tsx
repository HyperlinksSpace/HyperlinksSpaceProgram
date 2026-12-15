import { useMemo, useSyncExternalStore } from "react";

import {
  getTelegramTotalUnread,
  subscribeTelegramTotalUnread,
} from "../../messages/telegramUnreadStore";
import { MessageChatListFoldersStrip } from "./MessageChatListFoldersStrip";

/**
 * Chat folders row directly under Feed/Messages. Messages section only;
 * hidden on Feed/Tasks/…. Always includes trailing Edit folders (even with no
 * custom folders / settings-gear rows).
 */
export function AuthenticatedHomeMessagesFoldersUnderNav({
  messagesSectionActive,
}: {
  messagesSectionActive: boolean;
}) {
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

  if (!messagesSectionActive) return null;

  return (
    <MessageChatListFoldersStrip
      badgeByFolderId={folderBadges}
      rulePlacement="bottom"
    />
  );
}
