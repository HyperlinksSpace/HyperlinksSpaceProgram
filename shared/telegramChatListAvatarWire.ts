import { TELEGRAM_THREAD_NO_AVATAR } from "./telegramThreadConstants.js";

/**
 * Chat-list HTTP payloads must not embed JPEG data-URLs. At ~11KB/row that
 * turns a 500-row page into multi-MB JSON; forceFull (~600 rows) hit ~9MB and
 * the web client aborted mid-body → `HTTP_200` poll errors while the UI stuck
 * on the first 20 rows (felt like lazy loading).
 *
 * Keep the no-avatar sentinel; drop `data:` embeds so the client uses the
 * avatar proxy (same as rows that never had an embedded face).
 */
export function telegramChatListAvatarUrlForWire(
  avatarUrl: unknown,
): string | null {
  if (typeof avatarUrl !== "string") return null;
  const trimmed = avatarUrl.trim();
  if (!trimmed) return null;
  if (trimmed === TELEGRAM_THREAD_NO_AVATAR) return TELEGRAM_THREAD_NO_AVATAR;
  if (trimmed.startsWith("data:")) return null;
  return trimmed;
}
