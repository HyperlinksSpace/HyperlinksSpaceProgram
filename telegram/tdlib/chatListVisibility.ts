import type { Client } from "tdl";
import { isSavedMessagesPeer } from "../../shared/savedMessages.js";
import { specialUserForceIncludedPeerUserIds } from "../../shared/specialTelegramUsers.js";
import {
  isPrivateTdChat,
  peerUserIdFromChat,
  type TdChat,
} from "./chatPreview.js";
import { isDeletedTdUser } from "./tdUserProfile.js";
import { loadBlockedUserIdSet } from "./userProfile.js";

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** True when this private peer must not appear in the main chat list. */
export async function isHiddenPrivatePeer(
  client: Client,
  userId: number,
  blockedIds?: ReadonlySet<number>,
): Promise<boolean> {
  if (!Number.isFinite(userId) || userId <= 0) return false;
  const blocked = blockedIds ?? (await loadBlockedUserIdSet(client));
  if (blocked.has(Math.trunc(userId))) return true;
  try {
    const user = await client.invoke({ _: "getUser", user_id: Math.trunc(userId) });
    return isDeletedTdUser(user);
  } catch {
    return false;
  }
}

/**
 * Empty dialogs (no last message) — typically deleted / cleared shells that
 * otherwise pile up at the unpositioned tail of the chat list.
 * Keep Saved Messages and force-included special peers even when empty.
 */
export function shouldOmitEmptyDialog(
  chat: TdChat,
  options?: { selfUserId?: number | null },
): boolean {
  if (chat.last_message != null) return false;
  const peerId = peerUserIdFromChat(chat);
  if (isSavedMessagesPeer(peerId, options?.selfUserId ?? null)) return false;
  if (
    peerId != null &&
    specialUserForceIncludedPeerUserIds().includes(Math.trunc(peerId))
  ) {
    return false;
  }
  return true;
}

export function omitEmptyDialogChats(
  chats: TdChat[],
  options?: { selfUserId?: number | null },
): TdChat[] {
  if (chats.length === 0) return chats;
  return chats.filter((chat) => !shouldOmitEmptyDialog(chat, options));
}

/**
 * Drop private dialogs for blocked or deleted accounts, and empty dialogs with
 * no last message. Matches product intent: those rows should not appear in the
 * visible chat list (stricter than stock Desktop).
 */
export async function omitHiddenPrivateChats(
  client: Client,
  chats: TdChat[],
  options?: { selfUserId?: number | null },
): Promise<TdChat[]> {
  if (chats.length === 0) return chats;
  const blocked = await loadBlockedUserIdSet(client);
  const peerIds = new Set<number>();
  for (const chat of chats) {
    if (!isPrivateTdChat(chat)) continue;
    const peerId = peerUserIdFromChat(chat);
    if (peerId != null && peerId > 0) peerIds.add(peerId);
  }
  const deleted = new Set<number>();
  await mapWithConcurrency([...peerIds], 8, async (userId) => {
    if (blocked.has(userId)) return;
    try {
      const user = await client.invoke({ _: "getUser", user_id: userId });
      if (isDeletedTdUser(user)) deleted.add(userId);
    } catch {
      /* keep chat if getUser fails */
    }
  });
  const withoutHidden =
    blocked.size === 0 && deleted.size === 0
      ? chats
      : chats.filter((chat) => {
          if (!isPrivateTdChat(chat)) return true;
          const peerId = peerUserIdFromChat(chat);
          if (peerId == null) return true;
          if (blocked.has(peerId)) return false;
          if (deleted.has(peerId)) return false;
          return true;
        });
  return omitEmptyDialogChats(withoutHidden, options);
}
