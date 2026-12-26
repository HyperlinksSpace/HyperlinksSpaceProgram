/** Drop per-account messenger UI caches so a slot switch cannot leak chats. */

import { clearAuthenticatedHomeSelectedChat } from "../authenticatedHomeSelectedChat";
import { clearAllChatHistoryCache } from "../messageChatHistoryCache";
import { clearAllChatScrollPositions } from "../messageChatScrollCache";
import {
  setTelegramFolderUnreadById,
  setTelegramTotalUnread,
} from "./telegramUnreadStore";

export function resetMessengerClientSession(): void {
  clearAuthenticatedHomeSelectedChat();
  clearAllChatHistoryCache();
  clearAllChatScrollPositions();
  setTelegramTotalUnread(0);
  setTelegramFolderUnreadById({});
}
