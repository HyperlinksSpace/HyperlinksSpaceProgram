/** Pub/sub for total Telegram unread message count (summed across all chats). */

let totalUnread = 0;
const listeners = new Set<() => void>();

const EMPTY_FOLDER_UNREAD: Record<string, number> = {};
let folderUnreadById: Record<string, number> = EMPTY_FOLDER_UNREAD;
const folderListeners = new Set<() => void>();

export function getTelegramTotalUnread(): number {
  return totalUnread;
}

export function setTelegramTotalUnread(count: number): void {
  const next = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (next === totalUnread) return;
  totalUnread = next;
  for (const listener of listeners) listener();
}

export function subscribeTelegramTotalUnread(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function normalizeFolderUnreadMap(
  raw: Record<string, number> | null | undefined,
): Record<string, number> {
  if (!raw || typeof raw !== "object") return EMPTY_FOLDER_UNREAD;
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const count = Number(value);
    if (!key || !Number.isFinite(count) || count <= 0) continue;
    next[key] = Math.floor(count);
  }
  return Object.keys(next).length > 0 ? next : EMPTY_FOLDER_UNREAD;
}

function folderUnreadMapsEqual(
  a: Record<string, number>,
  b: Record<string, number>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function getTelegramFolderUnreadById(): Record<string, number> {
  return folderUnreadById;
}

export function setTelegramFolderUnreadById(
  nextRaw: Record<string, number> | null | undefined,
): void {
  const next = normalizeFolderUnreadMap(nextRaw);
  if (folderUnreadMapsEqual(folderUnreadById, next)) return;
  folderUnreadById = next;
  for (const listener of folderListeners) listener();
}

export function subscribeTelegramFolderUnread(listener: () => void): () => void {
  folderListeners.add(listener);
  return () => {
    folderListeners.delete(listener);
  };
}

type FolderUnreadChatRow = {
  telegram_chat_id: number;
  unread_count: number;
  chat_folder_ids?: number[];
};

/** Sum unread messages in each folder, matching the All-folder total style. */
export function sumTelegramFolderUnreadById(
  chats: readonly FolderUnreadChatRow[],
  folderIds: readonly number[],
  folderChatIds: Record<string, number[]>,
): Record<string, number> {
  const byChatId = new Map<number, FolderUnreadChatRow>();
  for (const row of chats) {
    byChatId.set(row.telegram_chat_id, row);
  }
  const out: Record<string, number> = {};
  for (const folderId of folderIds) {
    if (!Number.isFinite(folderId) || folderId <= 0) continue;
    const key = String(Math.trunc(folderId));
    const orderedIds = folderChatIds[key];
    let sum = 0;
    if (Array.isArray(orderedIds)) {
      for (const chatId of orderedIds) {
        const row = byChatId.get(chatId);
        if (row && row.unread_count > 0) sum += row.unread_count;
      }
    } else {
      for (const row of chats) {
        if ((row.chat_folder_ids ?? []).includes(folderId) && row.unread_count > 0) {
          sum += row.unread_count;
        }
      }
    }
    if (sum > 0) out[key] = sum;
  }
  return out;
}

/** Format large counts like Telegram: 1K, 10.4M, etc. */
export function formatTelegramUnreadLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  if (count < 1_000) return String(Math.floor(count));
  if (count < 1_000_000) {
    const k = count / 1_000;
    return k >= 10 ? `${Math.floor(k)}K` : `${k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  const m = count / 1_000_000;
  return m >= 10 ? `${Math.floor(m)}M` : `${m.toFixed(1).replace(/\.0$/, "")}M`;
}
