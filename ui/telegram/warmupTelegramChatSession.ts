import { buildApiUrl } from "../../api/_base";
import { openIosCompetingRead } from "./iosCompetingRead";

/** Resume TDLib on the gateway; optionally open a chat for typing / live updates. */
export async function warmupTelegramChatSession(
  chatId?: number,
  options?: {
    /**
     * Open-chat history aborts competing list/profile reads. Keep the open-chat
     * warmup alive so TDLib can open the peer before getChatHistory.
     */
    protectFromAbort?: boolean;
  },
): Promise<void> {
  const competing = options?.protectFromAbort === true ? null : openIosCompetingRead();
  try {
    await fetch(buildApiUrl("/api/telegram-messages-warmup"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      signal: competing?.signal,
      body: JSON.stringify(
        chatId != null && Number.isFinite(chatId) ? { chat_id: chatId } : {},
      ),
    }).catch(() => {});
  } finally {
    competing?.finish();
  }
}
