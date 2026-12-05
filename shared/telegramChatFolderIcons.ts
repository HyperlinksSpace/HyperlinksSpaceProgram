/**
 * TDLib chat-folder icon names → emoji (same mapping as `DialogFilter::init_icon_names`
 * in td/telegram/DialogFilter.cpp).
 */
export const TELEGRAM_CHAT_FOLDER_ICON_EMOJI: Readonly<Record<string, string>> = {
  All: "💬",
  Unread: "✅",
  Unmuted: "🔔",
  Bots: "🤖",
  Channels: "📢",
  Groups: "👥",
  Private: "👤",
  Custom: "📁",
  Setup: "📋",
  Cat: "🐱",
  Crown: "👑",
  Favorite: "⭐",
  Flower: "🌹",
  Game: "🎮",
  Home: "🏠",
  Love: "❤️",
  Mask: "🎭",
  Party: "🍸",
  Sport: "⚽",
  Study: "🎓",
  Trade: "📈",
  Travel: "✈️",
  Work: "💼",
  Airplane: "🛩",
  Book: "📖",
  Light: "💡",
  Like: "👍",
  Money: "💰",
  Note: "🎵",
  Palette: "🎨",
};

/** Canonical TDLib icon name casing, or null if unknown. */
export function normalizeTelegramChatFolderIconName(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (TELEGRAM_CHAT_FOLDER_ICON_EMOJI[trimmed]) return trimmed;
  const match = Object.keys(TELEGRAM_CHAT_FOLDER_ICON_EMOJI).find(
    (name) => name.toLowerCase() === trimmed.toLowerCase(),
  );
  return match ?? null;
}

/** Emoji for a TDLib folder icon name; falls back to Custom folder glyph. */
export function telegramChatFolderIconEmoji(
  iconName: string | null | undefined,
): string {
  const canonical = normalizeTelegramChatFolderIconName(iconName);
  if (canonical) return TELEGRAM_CHAT_FOLDER_ICON_EMOJI[canonical]!;
  return TELEGRAM_CHAT_FOLDER_ICON_EMOJI.Custom!;
}
