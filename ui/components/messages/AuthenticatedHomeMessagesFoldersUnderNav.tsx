import { useMemo, useSyncExternalStore } from "react";

import {
  getTelegramFolderUnreadById,
  getTelegramTotalUnread,
  subscribeTelegramFolderUnread,
  subscribeTelegramTotalUnread,
} from "../../messages/telegramUnreadStore";
import { MessageChatListFoldersStrip } from "./MessageChatListFoldersStrip";

/**
 * Chat folders row directly under Feed/Messages. Messages section only;
 * hidden on Feed/Tasks/…. Trailing action is Add folders (plus) when empty,
 * otherwise Edit folders.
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
  const folderUnreadById = useSyncExternalStore(
    subscribeTelegramFolderUnread,
    getTelegramFolderUnreadById,
    getTelegramFolderUnreadById,
  );
  const folderBadges = useMemo(() => {
    const badges: Partial<Record<string, number>> = { ...folderUnreadById };
    if (totalUnread > 0) {
      badges.all = totalUnread;
    }
    return badges;
  }, [folderUnreadById, totalUnread]);

  if (!messagesSectionActive) return null;

  return (
    <MessageChatListFoldersStrip
      badgeByFolderId={folderBadges}
      rulePlacement="bottom"
    />
  );
}
