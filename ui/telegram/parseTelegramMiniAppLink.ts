export type TelegramMiniAppOpenMode = "compact" | "fullscreen" | "fullsize";

export type ParsedTelegramMiniAppLink = {
  botUsername: string;
  /** Named Mini App (`t.me/bot/app`). Empty for Main Mini App (`t.me/bot?startapp=`). */
  shortName: string;
  startParam: string;
  mode: TelegramMiniAppOpenMode;
};

const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);
const USERNAME_RE = /^[A-Za-z0-9_]{3,}$/;
const SHORT_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

function parseMode(raw: string | null): TelegramMiniAppOpenMode {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "compact") return "compact";
  if (value === "fullscreen") return "fullscreen";
  return "fullsize";
}

function parseHttpMiniAppLink(url: URL): ParsedTelegramMiniAppLink | null {
  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  if (!TELEGRAM_HOSTS.has(host)) return null;

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 0) return null;

  let botUsername = parts[0]!;
  if (botUsername.toLowerCase() === "s" && parts[1]) {
    botUsername = parts[1]!;
  }
  if (!USERNAME_RE.test(botUsername)) return null;

  const startParam = (
    url.searchParams.get("startapp") ??
    url.searchParams.get("startattach") ??
    ""
  ).trim();
  const mode = parseMode(url.searchParams.get("mode"));

  // t.me/bot/appname — second segment is the Mini App short name, not a message id.
  const shortNameRaw =
    parts[0]!.toLowerCase() === "s" ? (parts[2] ?? "") : (parts[1] ?? "");
  if (shortNameRaw) {
    if (/^\d+$/.test(shortNameRaw)) return null;
    if (!SHORT_NAME_RE.test(shortNameRaw)) return null;
    return {
      botUsername,
      shortName: shortNameRaw,
      startParam,
      mode,
    };
  }

  // t.me/bot?startapp=… opens the bot Main Mini App.
  if (startParam) {
    return {
      botUsername,
      shortName: "",
      startParam,
      mode,
    };
  }

  return null;
}

function parseTgResolveMiniAppLink(raw: string): ParsedTelegramMiniAppLink | null {
  if (!/^tg:\/\/resolve\?/i.test(raw)) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw.slice(raw.indexOf("?") + 1));
  } catch {
    return null;
  }
  const botUsername = (params.get("domain") ?? "").trim();
  if (!USERNAME_RE.test(botUsername)) return null;
  const shortName = (params.get("appname") ?? "").trim();
  const startParam = (params.get("startapp") ?? params.get("startattach") ?? "").trim();
  const mode = parseMode(params.get("mode"));
  if (shortName) {
    if (!SHORT_NAME_RE.test(shortName) || /^\d+$/.test(shortName)) return null;
    return { botUsername, shortName, startParam, mode };
  }
  if (startParam) {
    return { botUsername, shortName: "", startParam, mode };
  }
  return null;
}

/** Parse Telegram Mini App direct links such as `t.me/bot/app?mode=compact`. */
export function parseTelegramMiniAppLink(url: string): ParsedTelegramMiniAppLink | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  const tgParsed = parseTgResolveMiniAppLink(trimmed);
  if (tgParsed) return tgParsed;

  try {
    const withScheme = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : /^(t\.me|telegram\.me|telegram\.dog)\//i.test(trimmed)
        ? `https://${trimmed}`
        : trimmed;
    return parseHttpMiniAppLink(new URL(withScheme));
  } catch {
    return null;
  }
}
