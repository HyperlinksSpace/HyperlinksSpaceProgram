/** On-disk identity for each TDLib messenger slot. */

import fs from "fs";
import path from "path";
import { getTdlibDbRoot, messengerSlotDirName } from "./env.js";

export type MessengerAccountMeta = {
  telegramUserId: number;
  title: string | null;
  username: string | null;
};

function metaPath(telegramUsername: string, slot: number): string {
  return path.join(getTdlibDbRoot(), messengerSlotDirName(telegramUsername, slot), "hsp_account.json");
}

export function readMessengerAccountMeta(
  telegramUsername: string,
  slot: number,
): MessengerAccountMeta | null {
  try {
    const raw = fs.readFileSync(metaPath(telegramUsername, slot), "utf8");
    const parsed = JSON.parse(raw) as Partial<MessengerAccountMeta>;
    const telegramUserId = Number(parsed.telegramUserId);
    if (!Number.isFinite(telegramUserId)) return null;
    return {
      telegramUserId: Math.trunc(telegramUserId),
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : null,
      username:
        typeof parsed.username === "string" && parsed.username.trim() ? parsed.username.trim() : null,
    };
  } catch {
    return null;
  }
}

export function writeMessengerAccountMeta(
  telegramUsername: string,
  slot: number,
  meta: MessengerAccountMeta,
): void {
  try {
    const file = metaPath(telegramUsername, slot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        telegramUserId: Math.trunc(meta.telegramUserId) || 0,
        title: meta.title?.trim() || null,
        username: meta.username?.trim() || null,
      }),
      "utf8",
    );
  } catch {
    /* best effort */
  }
}

export function messengerAccountTitle(user: {
  first_name?: string;
  last_name?: string;
}): string | null {
  const title = [user.first_name, user.last_name]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(" ");
  return title || null;
}
