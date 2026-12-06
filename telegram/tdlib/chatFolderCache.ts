/** Chat folders from TDLib `updateChatFolders` (no getChatFolders API). */

import { normalizeTelegramChatFolderIconName } from "../../shared/telegramChatFolderIcons.js";

export type CachedChatFolder = {
  id: number;
  /** Folder title as set in Telegram (not app-locale translated). */
  title: string;
  /** TDLib `chatFolderIcon.name` (chosen or default). */
  iconName: string | null;
  /** Custom emoji id from the folder title, when present. */
  customEmojiId: string | null;
};

export type CachedChatFoldersState = {
  folders: CachedChatFolder[];
  /** 0-based index of the main chat list among folders. */
  mainChatListPosition: number;
};

type TdChatFolderInfoRaw = {
  id?: number;
  title?: unknown;
  name?: unknown;
  icon?: { name?: unknown } | null;
};

type TdUpdateChatFolders = {
  chat_folders?: TdChatFolderInfoRaw[];
  main_chat_list_position?: number;
};

const foldersByUser = new Map<string, CachedChatFoldersState>();
/** Ordered chat ids per folder from TDLib `getChats(chatListFolder)`. */
const folderChatIdsByUser = new Map<string, Map<number, number[]>>();

function parseFolderTitle(row: TdChatFolderInfoRaw): string {
  const name = row.name;
  if (name && typeof name === "object" && !Array.isArray(name)) {
    const textObj = (name as { text?: unknown }).text;
    if (textObj && typeof textObj === "object" && !Array.isArray(textObj)) {
      const text = (textObj as { text?: unknown }).text;
      if (typeof text === "string" && text.trim()) return text.trim();
    }
    if (typeof (name as { text?: unknown }).text === "string") {
      const text = ((name as { text: string }).text || "").trim();
      if (text) return text;
    }
  }
  if (typeof name === "string" && name.trim()) return name.trim();
  if (typeof row.title === "string" && row.title.trim()) return row.title.trim();
  if (row.title && typeof row.title === "object" && !Array.isArray(row.title)) {
    const titleObj = row.title as { text?: unknown };
    if (typeof titleObj.text === "string" && titleObj.text.trim()) {
      return titleObj.text.trim();
    }
    // formattedText nested as title.text.text (older / alternate shapes)
    if (titleObj.text && typeof titleObj.text === "object" && !Array.isArray(titleObj.text)) {
      const nested = (titleObj.text as { text?: unknown }).text;
      if (typeof nested === "string" && nested.trim()) return nested.trim();
    }
  }
  return "";
}

/**
 * Build a cached folder row from TDLib `chatFolder` / `chatFolderInfo`.
 * `getChatFolder` returns `chatFolder` without `id` — pass `folderId` from the request.
 */
export function cachedChatFolderFromTd(
  folderId: number,
  tdFolder: unknown,
): CachedChatFolder {
  const id = Math.trunc(folderId);
  const row =
    tdFolder && typeof tdFolder === "object" && !Array.isArray(tdFolder)
      ? (tdFolder as TdChatFolderInfoRaw)
      : {};
  const title = parseFolderTitle(row);
  return {
    id,
    title: title || `Folder ${id}`,
    iconName: parseFolderIconName(row),
    customEmojiId: parseFolderCustomEmojiId(row),
  };
}

/**
 * Insert or update a folder discovered via `getChatFolder` when `updateChatFolders`
 * was never received (or arrived before username binding).
 */
export function upsertChatFolderFromTd(
  telegramUsername: string,
  folderId: number,
  tdFolder: unknown,
): boolean {
  if (!Number.isFinite(folderId) || folderId <= 0) return false;
  const nextFolder = cachedChatFolderFromTd(folderId, tdFolder);
  const current = getChatFoldersState(telegramUsername);
  const idx = current.folders.findIndex((folder) => folder.id === nextFolder.id);
  let nextFolders: CachedChatFolder[];
  if (idx < 0) {
    nextFolders = [...current.folders, nextFolder];
  } else {
    const prev = current.folders[idx]!;
    if (
      prev.title === nextFolder.title &&
      prev.iconName === nextFolder.iconName &&
      prev.customEmojiId === nextFolder.customEmojiId
    ) {
      return false;
    }
    nextFolders = current.folders.slice();
    nextFolders[idx] = {
      ...prev,
      title: nextFolder.title || prev.title,
      iconName: nextFolder.iconName ?? prev.iconName,
      customEmojiId: nextFolder.customEmojiId ?? prev.customEmojiId,
    };
  }
  setChatFoldersState(telegramUsername, {
    folders: nextFolders,
    mainChatListPosition: current.mainChatListPosition,
  });
  return true;
}

function parseFolderIconName(row: TdChatFolderInfoRaw): string | null {
  const raw = row.icon?.name;
  return normalizeTelegramChatFolderIconName(
    typeof raw === "string" ? raw : null,
  );
}

function parseFolderCustomEmojiId(row: TdChatFolderInfoRaw): string | null {
  const name = row.name;
  const textObj =
    name && typeof name === "object" && !Array.isArray(name)
      ? (name as { text?: unknown }).text
      : null;
  const entities =
    textObj && typeof textObj === "object" && !Array.isArray(textObj)
      ? (textObj as { entities?: unknown }).entities
      : null;
  if (!Array.isArray(entities)) return null;
  for (const entity of entities) {
    if (!entity || typeof entity !== "object") continue;
    const type = (entity as { type?: { _?: string; custom_emoji_id?: unknown } }).type;
    if (type?._ !== "textEntityTypeCustomEmoji") continue;
    const idRaw = type.custom_emoji_id;
    if (typeof idRaw === "string" && idRaw.trim()) return idRaw.trim();
    if (typeof idRaw === "number" && Number.isFinite(idRaw) && idRaw > 0) {
      return String(Math.trunc(idRaw));
    }
  }
  return null;
}

function parseFoldersState(update: TdUpdateChatFolders): CachedChatFoldersState {
  const folders: CachedChatFolder[] = [];
  const seen = new Set<number>();
  for (const row of update.chat_folders ?? []) {
    const idRaw = row?.id;
    if (typeof idRaw !== "number" || !Number.isFinite(idRaw) || idRaw <= 0) continue;
    const id = Math.trunc(idRaw);
    if (seen.has(id)) continue;
    seen.add(id);
    const title = parseFolderTitle(row);
    folders.push({
      id,
      title: title || `Folder ${id}`,
      iconName: parseFolderIconName(row),
      customEmojiId: parseFolderCustomEmojiId(row),
    });
  }
  const posRaw = update.main_chat_list_position;
  const mainChatListPosition =
    typeof posRaw === "number" && Number.isFinite(posRaw) && posRaw >= 0
      ? Math.min(Math.trunc(posRaw), folders.length)
      : folders.length;
  return { folders, mainChatListPosition };
}

function foldersStateEqual(a: CachedChatFoldersState, b: CachedChatFoldersState): boolean {
  if (a.mainChatListPosition !== b.mainChatListPosition) return false;
  if (a.folders.length !== b.folders.length) return false;
  for (let i = 0; i < a.folders.length; i++) {
    const left = a.folders[i]!;
    const right = b.folders[i]!;
    if (
      left.id !== right.id ||
      left.title !== right.title ||
      left.iconName !== right.iconName ||
      left.customEmojiId !== right.customEmojiId
    ) {
      return false;
    }
  }
  return true;
}

function folderMemberMap(telegramUsername: string): Map<number, number[]> {
  let map = folderChatIdsByUser.get(telegramUsername);
  if (!map) {
    map = new Map();
    folderChatIdsByUser.set(telegramUsername, map);
  }
  return map;
}

export function setChatFoldersState(
  telegramUsername: string,
  state: CachedChatFoldersState,
): CachedChatFoldersState {
  const prev = foldersByUser.get(telegramUsername);
  if (prev && foldersStateEqual(prev, state)) return prev;
  foldersByUser.set(telegramUsername, state);
  // Drop membership for folders that no longer exist.
  const members = folderChatIdsByUser.get(telegramUsername);
  if (members) {
    const keep = new Set(state.folders.map((folder) => folder.id));
    for (const folderId of [...members.keys()]) {
      if (!keep.has(folderId)) members.delete(folderId);
    }
  }
  return state;
}

/** Patch icon / custom-emoji fields after `getChatFolder` resolution. */
export function patchChatFolderIcons(
  telegramUsername: string,
  patches: ReadonlyArray<{
    id: number;
    iconName?: string | null;
    customEmojiId?: string | null;
  }>,
): boolean {
  const current = getChatFoldersState(telegramUsername);
  if (current.folders.length === 0 || patches.length === 0) return false;
  let changed = false;
  const nextFolders = current.folders.map((folder) => {
    const patch = patches.find((row) => row.id === folder.id);
    if (!patch) return folder;
    const iconName =
      patch.iconName !== undefined
        ? normalizeTelegramChatFolderIconName(patch.iconName) ?? folder.iconName
        : folder.iconName;
    const customEmojiId =
      patch.customEmojiId !== undefined
        ? patch.customEmojiId && String(patch.customEmojiId).trim()
          ? String(patch.customEmojiId).trim()
          : null
        : folder.customEmojiId;
    if (iconName === folder.iconName && customEmojiId === folder.customEmojiId) {
      return folder;
    }
    changed = true;
    return { ...folder, iconName, customEmojiId };
  });
  if (!changed) return false;
  foldersByUser.set(telegramUsername, {
    ...current,
    folders: nextFolders,
  });
  return true;
}

export function getChatFoldersState(telegramUsername: string): CachedChatFoldersState {
  return foldersByUser.get(telegramUsername) ?? { folders: [], mainChatListPosition: 0 };
}

/** Ordered folder ids (TDLib order, not sorted by id). */
export function getChatFolderIds(telegramUsername: string): number[] {
  return getChatFoldersState(telegramUsername).folders.map((folder) => folder.id);
}

/**
 * Record ordered chat ids for a folder from `getChats(chatListFolder)`.
 * Returns true when the membership list changed.
 */
export function setChatFolderMemberIds(
  telegramUsername: string,
  folderId: number,
  chatIds: readonly number[],
): boolean {
  if (!Number.isFinite(folderId) || folderId <= 0) return false;
  const id = Math.trunc(folderId);
  const next = [
    ...new Set(
      chatIds
        .map((chatId) => Number(chatId))
        .filter((chatId) => Number.isFinite(chatId) && chatId !== 0)
        .map((chatId) => Math.trunc(chatId)),
    ),
  ];
  const map = folderMemberMap(telegramUsername);
  const prev = map.get(id);
  if (
    prev &&
    prev.length === next.length &&
    prev.every((chatId, index) => chatId === next[index])
  ) {
    return false;
  }
  map.set(id, next);
  return true;
}

export function getChatFolderMemberIds(
  telegramUsername: string,
  folderId: number,
): number[] {
  if (!Number.isFinite(folderId) || folderId <= 0) return [];
  return folderMemberMap(telegramUsername).get(Math.trunc(folderId)) ?? [];
}

/** All folder → ordered chat ids for API payloads. */
export function getAllChatFolderMemberIds(
  telegramUsername: string,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  const map = folderChatIdsByUser.get(telegramUsername);
  if (!map) return out;
  for (const [folderId, chatIds] of map) {
    out[String(folderId)] = chatIds;
  }
  return out;
}

/** Flat set of every chat id that appears in any folder (for serve filters). */
export function getAllChatFolderMemberIdSet(telegramUsername: string): Set<number> {
  const out = new Set<number>();
  const map = folderChatIdsByUser.get(telegramUsername);
  if (!map) return out;
  for (const chatIds of map.values()) {
    for (const chatId of chatIds) out.add(chatId);
  }
  return out;
}

/** Folder ids that currently list this chat (from getChats membership). */
export function getFolderIdsForChat(
  telegramUsername: string,
  chatId: number,
): number[] {
  const map = folderChatIdsByUser.get(telegramUsername);
  if (!map || !Number.isFinite(chatId) || chatId === 0) return [];
  const want = Math.trunc(chatId);
  const ids: number[] = [];
  for (const [folderId, chatIds] of map) {
    if (chatIds.includes(want)) ids.push(folderId);
  }
  return ids;
}

export function mergeChatFolderIds(
  telegramUsername: string,
  chatId: number,
  fromPositions: readonly number[] | null | undefined,
): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of fromPositions ?? []) {
    if (!Number.isFinite(id) || id <= 0) continue;
    const trunc = Math.trunc(id);
    if (seen.has(trunc)) continue;
    seen.add(trunc);
    out.push(trunc);
  }
  for (const id of getFolderIdsForChat(telegramUsername, chatId)) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Ingest `updateChatFolders`. Returns `{ state, changed }`.
 * Preserves Telegram folder order and titles as set on the account.
 */
export function ingestChatFoldersUpdate(
  telegramUsername: string,
  update: TdUpdateChatFolders,
): { state: CachedChatFoldersState; changed: boolean } {
  const next = parseFoldersState(update);
  const prev = foldersByUser.get(telegramUsername);
  const changed = !prev || !foldersStateEqual(prev, next);
  if (changed) {
    setChatFoldersState(telegramUsername, next);
  }
  return { state: getChatFoldersState(telegramUsername), changed };
}

/** @deprecated Prefer {@link ingestChatFoldersUpdate}; kept for call sites expecting ids. */
export function ingestChatFoldersUpdateIds(
  telegramUsername: string,
  update: TdUpdateChatFolders,
): number[] {
  return ingestChatFoldersUpdate(telegramUsername, update).state.folders.map((f) => f.id);
}

export function clearChatFolderIds(telegramUsername: string): void {
  foldersByUser.delete(telegramUsername);
  folderChatIdsByUser.delete(telegramUsername);
}

export function clearChatFolders(telegramUsername: string): void {
  clearChatFolderIds(telegramUsername);
}
