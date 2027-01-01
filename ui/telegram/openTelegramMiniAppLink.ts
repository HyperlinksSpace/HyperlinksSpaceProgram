import { openAuthenticatedHomeChatHistory } from "../authenticatedHomeSelectedChat";
import { openMessageChatBotWebApp } from "../components/messages/MessageChatBotWebAppContext";
import { openTelegramBotWebApp } from "./openTelegramBotWebApp";
import { resolveTelegramChatByUsername } from "./openTelegramEntityLink";
import {
  parseTelegramMiniAppLink,
  type ParsedTelegramMiniAppLink,
} from "./parseTelegramMiniAppLink";

function botUserIdFromChat(chat: {
  telegram_chat_id: number;
  peer_user_id?: number | null;
}): number {
  if (chat.peer_user_id != null && chat.peer_user_id > 0) return chat.peer_user_id;
  return chat.telegram_chat_id > 0 ? chat.telegram_chat_id : 0;
}

async function launchParsedMiniApp(parsed: ParsedTelegramMiniAppLink): Promise<boolean> {
  const chat = await resolveTelegramChatByUsername(parsed.botUsername);
  if (!chat) return false;

  const botUserId = botUserIdFromChat(chat);
  if (botUserId <= 0) {
    openAuthenticatedHomeChatHistory(chat);
    return true;
  }

  const result = await openTelegramBotWebApp({
    chatId: chat.telegram_chat_id,
    botUserId,
    startParameter: parsed.startParam,
    webAppShortName: parsed.shortName,
    mode: parsed.mode,
    source: parsed.shortName ? "direct_link" : "direct_main",
  });
  if (!result.ok) {
    openAuthenticatedHomeChatHistory(chat);
    return true;
  }

  const opened = openMessageChatBotWebApp({
    url: result.url,
    title: parsed.shortName || chat.title || "Mini App",
    launchId: result.launch_id,
    mode: parsed.mode,
  });
  if (!opened) {
    openAuthenticatedHomeChatHistory(chat);
  }
  return true;
}

/**
 * Open a Telegram Mini App link inside Hyperlinks Space.
 * Returns true when the URL is a Mini App link (handled; never sent to the browser).
 */
export async function tryOpenTelegramMiniAppLinkInApp(url: string): Promise<boolean> {
  const parsed = parseTelegramMiniAppLink(url);
  if (!parsed) return false;
  await launchParsedMiniApp(parsed);
  return true;
}
