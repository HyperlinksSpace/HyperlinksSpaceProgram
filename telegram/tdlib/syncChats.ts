import fs from "fs";
import type { Client } from "tdl";
import { markTelegramMessagesConnected } from "../../database/telegramMessages.js";
import { touchMtprotoSync, upsertMtprotoSession } from "../../database/telegramMtproto.js";
import { TELEGRAM_THREAD_NO_AVATAR } from "../../shared/telegramThreadConstants.js";
import { getTdlibUserDir } from "./env.js";
import {
  archiveListOrderKey,
  chatFolderIdsFromTdChat,
  chatTitle,
  chatUsernameFromChat,
  isArchiveOnlyChat,
  isChatPinnedInArchiveList,
  isChatPinnedInMainList,
  lastMessageAtIso,
  mainListOrderKey,
  chatListOrderKey,
  normalizeUnreadCount,
  lastReadOutboxMessageIdFromChat,
  lastReadInboxMessageIdFromChat,
  memberCountFromChat,
  isPrivateTdChat,
  peerUserIdFromChat,
  peerUsernameFromChat,
  presenceFromTdlibStatus,
  previewFromMessage,
  resolveLastMessagePreview,
  resolveLastMessagePreviewPayload,
  resolvePinOrder,
  usernameFromTdUser,
  type TdChat,
  type TdChatListRef,
  voiceChatFromTdChat,
} from "./chatPreview.js";
import {
  cachedChatFolderFromTd,
  getChatFolderIds,
  getChatFolderMemberIds,
  getChatFoldersState,
  mergeChatFolderIds,
  patchChatFolderIcons,
  setChatFolderMemberIds,
  setChatFoldersState,
  type CachedChatFolder,
} from "./chatFolderCache.js";
import { normalizeTelegramChatFolderIconName } from "../../shared/telegramChatFolderIcons.js";
import { verifyGroupCallLiveState } from "./voiceParticipants.js";
import {
  patchLiveChatEmojiStatus,
  patchLiveChatFromTdlib,
  patchLiveChatMemberMeta,
  seedLiveChatList,
  mergeLiveChatRows,
  bumpLiveChatRevision,
  getLiveChatList,
  setLiveChatSelfUserId,
  type LiveChatRow,
} from "./liveChatCache.js";
import { resolveMyUserId } from "./chatHistory.js";
import { logGateway } from "./gatewayLog.js";
import { emojiStatusCustomIdFromChat } from "./emojiStatus.js";
import { filterChatsForList, chatListTier, shouldIncludeChatInList, type ChatListTier } from "./chatListFilter.js";
import {
  omitHiddenPrivateChats,
  shouldOmitEmptyDialog,
} from "./chatListVisibility.js";
import { ensureSavedMessagesChat } from "./savedMessagesChat.js";
import { isSavedMessagesPeer } from "../../shared/savedMessages.js";
import {
  markArchiveChatSyncEnd,
  markArchiveChatSyncStart,
  markBackgroundChatSyncEnd,
  markBackgroundChatSyncStart,
  markTier3ChatSyncEnd,
  markTier3ChatSyncStart,
  resetChatListSyncMeta,
  resetTier3ListCursor,
  setArchiveListReady,
  setPositionedComplete,
  setStableTopReady,
  setTier3Available,
  getTier3ListCursor,
  isArchiveChatSyncInProgress,
  isArchiveListReady,
  isBackgroundChatSyncInProgress,
  isPositionedComplete,
  isTier3Available,
} from "./chatListSyncState.js";
import { userProfileFromTdUser } from "./tdUserProfile.js";
import { isActiveMessengerClient } from "./messengerSessionGuard.js";
import {
  specialUserForceIncludedPeerUserIds,
  SUPPLEMENTARY_CONTACT_SEARCH_QUERIES,
} from "../../shared/specialTelegramUsers.js";
import { chatKindFromTdChat, lastMessageListRowMetaFromChat } from "./messageHistoryMap.js";
import {
  chatPhotoHasLoopingVisual,
  profilePhotoMarkupFromTdChatPhoto,
  resolveUserChatPhoto,
} from "./chatPhoto.js";
import { listPhotoSizeCandidates } from "./photoParse.js";

type TdFile = {
  id?: number;
  local?: {
    path?: string;
    is_downloading_completed?: boolean;
    is_downloading_active?: boolean;
  };
};

const AVATAR_DOWNLOAD_TIMEOUT_MS = 15_000;
/** Desktop loads peer photos off the critical path — keep enrich parallel. */
const AVATAR_SYNC_CONCURRENCY = 12;
const PREVIEW_SYNC_CONCURRENCY = 12;
const PRESENCE_SYNC_CONCURRENCY = 8;
const MEMBER_COUNT_SYNC_CONCURRENCY = 6;

/** First paint: positioned main-list chats after all pins. */
export const INITIAL_POSITIONED_SYNC_LIMIT = 2000;
/**
 * First ordered seed before full sync — Telegram Desktop `kDialogsPerPage` (500).
 * Seeded as title+preview skeletons; avatars enrich in background (like loadPeerPhotos).
 */
export const STABLE_TOP_CHAT_PAGE_LIMIT = 500;
/**
 * Ordered main-list rows to seed mid-walk (titles + sync last-message text).
 * Matches Desktop `kDialogsFirstLoad` (20) for an early ordered snapshot.
 */
export const STABLE_TOP_FIRST_PAINT = 20;
/** Minimum ordered rows before an early mid-walk seed — fills the visible list. */
export const STABLE_TOP_MIN_FIRST_PAINT = 20;
/** If TDLib is slow, seed whatever ordered rows exist rather than holding forever. */
export const STABLE_TOP_FIRST_PAINT_FALLBACK_MS = 8_000;
/**
 * Enrich this many top rows first after paint (avatars + rich previews).
 * Does not gate {@link setStableTopReady} — Desktop paints placeholders immediately.
 */
export const STABLE_TOP_VISIBLE_ENRICH = 24;

/** Join concurrent ordered-top syncs for the same user (restore vs resync race). */
const stableTopSyncInflight = new Map<string, { client: Client; promise: Promise<number> }>();

export function getStableTopSyncInflight(
  telegramUsername: string,
): Promise<number> | null {
  return stableTopSyncInflight.get(telegramUsername)?.promise ?? null;
}

export function clearStableTopSyncInflight(telegramUsername: string): void {
  stableTopSyncInflight.delete(telegramUsername);
}

function messengerClientStillOwnsCache(telegramUsername: string, client: Client): boolean {
  return isActiveMessengerClient(telegramUsername, client);
}
/** @deprecated Use INITIAL_POSITIONED_SYNC_LIMIT — kept for client constant parity. */
export const INITIAL_MAIN_CHAT_SYNC_LIMIT = INITIAL_POSITIONED_SYNC_LIMIT;
/** Each deferred page after the initial snapshot — Desktop `kDialogsPerPage`. */
export const BACKGROUND_CHAT_SYNC_PAGE_SIZE = 500;
/** Unpositioned supplementary chats per on-demand batch. */
export const TIER3_CHAT_SYNC_BATCH_SIZE = 40;
/** Keep background pages snappy — chain like Desktop loadDialogs(). */
const BACKGROUND_CHAT_SYNC_PAGE_DELAY_MS = 50;
const BACKGROUND_CHAT_SYNC_START_DELAY_MS = 50;

export type SyncChatThreadsOptions = {
  /** Cap main-list chats (skips archive and full pagination when set). */
  maxMainChats?: number | null;
  includeArchive?: boolean;
  /** Contact/chat search supplements — expensive; off on the fast path. */
  includeSupplementarySearch?: boolean;
  /** Skip group member-count TDLib calls on the fast path. */
  skipMemberCounts?: boolean;
  /** Replace live cache (`seed`) vs merge pages (`mergeLiveChatRows`). */
  replaceCache?: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTdlibListExhaustedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = Number((err as { code?: unknown }).code);
  if (code === 404) return true;
  const message = String((err as { message?: unknown }).message ?? err);
  // TDLib loadChats completion is specifically HTTP-style 404.
  return /\b404\b/.test(message);
}

/**
 * TDLib contract: keep calling loadChats until it returns 404 (list fully known).
 * Without this, getChats pagination stops early (~150–255) on slim/no chat DB.
 */
async function loadChatsUntilExhausted(
  client: Client,
  chatList: TdChatListRef,
  options?: { maxRounds?: number; limit?: number },
): Promise<{ exhausted: boolean; rounds: number }> {
  const maxRounds = options?.maxRounds ?? 500;
  const limit = options?.limit ?? 100;
  for (let round = 0; round < maxRounds; round += 1) {
    try {
      await client.invoke({ _: "loadChats", chat_list: chatList, limit });
      // Brief yield so position updates land before the next load/getChats.
      await sleep(25);
    } catch (err) {
      if (isTdlibListExhaustedError(err)) {
        return { exhausted: true, rounds: round };
      }
      logGateway("load_chats_until_exhausted_error", {
        chatList,
        round,
        message: err instanceof Error ? err.message : String(err),
      });
      return { exhausted: false, rounds: round };
    }
  }
  return { exhausted: false, rounds: maxRounds };
}

async function resolveChatFolderIdsForSync(
  client: Client,
  telegramUsername?: string,
): Promise<number[]> {
  if (telegramUsername) {
    const cached = getChatFolderIds(telegramUsername);
    if (cached.length > 0) return cached;
  }
  // Fallback when updateChatFolders was missed: probe common folder ids and
  // register title/icon into cache so /v1/chats/list can populate the strip.
  const found: CachedChatFolder[] = [];
  for (let id = 1; id <= 40; id += 1) {
    try {
      const tdFolder = await client.invoke({ _: "getChatFolder", chat_folder_id: id });
      found.push(cachedChatFolderFromTd(id, tdFolder));
    } catch {
      /* invalid / inaccessible folder */
    }
  }
  if (telegramUsername && found.length > 0) {
    const prev = getChatFoldersState(telegramUsername);
    setChatFoldersState(telegramUsername, {
      folders: found,
      // Without updateChatFolders we don't know All's index — put All first.
      mainChatListPosition: 0,
    });
    bumpLiveChatRevision(telegramUsername);
    logGateway("chat_folders_recovered_via_probe", {
      telegramUsername,
      folderCount: found.length,
      folderIds: found.map((folder) => folder.id),
      titles: found.map((folder) => folder.title),
      hadPriorFolders: prev.folders.length > 0,
    });
  }
  return found.map((folder) => folder.id);
}

/** Re-fetch chat until TDLib populates `positions` (or retries exhaust). */
export async function hydrateChatPositions(
  client: Client,
  chatId: number,
  retries = 4,
): Promise<TdChat | null> {
  let last: TdChat | null = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
      last = chat;
      const positions = chat.positions;
      if (Array.isArray(positions) && positions.length > 0) {
        const hasUsableOrder = positions.some(
          (row) => typeof row.order === "string" && row.order !== "0",
        );
        if (hasUsableOrder) return chat;
      }
      if (attempt < retries) await sleep(150 + attempt * 100);
    } catch {
      return last;
    }
  }
  return last;
}

/**
 * Pick a getChats pagination anchor from the end of a page.
 * Never use order "0" — that used to stop sync at ~150 chats.
 */
async function findChatListPageAnchor(
  client: Client,
  chatIds: number[],
  chatList: TdChatListRef,
  known?: Map<number, TdChat> | TdChat[],
): Promise<{ order: string; chatId: number } | null> {
  const byId = new Map<number, TdChat>();
  if (Array.isArray(known)) {
    for (const chat of known) byId.set(chat.id, chat);
  } else if (known) {
    for (const [id, chat] of known) byId.set(id, chat);
  }

  for (let i = chatIds.length - 1; i >= 0; i -= 1) {
    const chatId = chatIds[i];
    if (chatId == null) continue;
    let chat = byId.get(chatId) ?? null;
    if (!chat) {
      chat = await hydrateChatPositions(client, chatId);
    }
    if (!chat) continue;
    const order = chatListOrderKey(chat, chatList);
    if (order && order !== "0") {
      return { order, chatId: chat.id };
    }
  }
  return null;
}

const GET_CHATS_FULL_LIMIT = 20_000;

async function getChatsSnapshot(
  client: Client,
  chatList: TdChatListRef,
  limit: number,
): Promise<{ chatIds: number[]; totalCount: number }> {
  try {
    // TDLib 1.7.7+: getChats only accepts chat_list + limit (no offset pagination).
    const list = (await client.invoke({
      _: "getChats",
      chat_list: chatList,
      limit: Math.max(1, Math.min(limit, GET_CHATS_FULL_LIMIT)),
    })) as { chat_ids?: number[]; total_count?: number };
    const chatIds = list.chat_ids ?? [];
    const totalCount =
      typeof list.total_count === "number" && Number.isFinite(list.total_count)
        ? list.total_count
        : chatIds.length;
    return { chatIds, totalCount };
  } catch {
    return { chatIds: [], totalCount: 0 };
  }
}

async function hydrateChatsByIds(
  client: Client,
  chatIds: number[],
  options?: { maxChats?: number },
): Promise<TdChat[]> {
  const maxChats = options?.maxChats;
  const ids =
    maxChats != null ? chatIds.slice(0, Math.max(maxChats * 2, maxChats)) : chatIds;
  const hydrated = await mapWithConcurrency(ids, PREVIEW_SYNC_CONCURRENCY, async (chatId) => {
    try {
      return await hydrateChatPositions(client, chatId);
    } catch {
      return null;
    }
  });
  const result: TdChat[] = [];
  const seen = new Set<number>();
  for (const chat of hydrated) {
    if (!chat || seen.has(chat.id)) continue;
    seen.add(chat.id);
    result.push(chat);
    if (maxChats != null && result.length >= maxChats) break;
  }
  return result;
}

type OrderedMainBatch = {
  chats: TdChat[];
  positionedComplete: boolean;
  positionedKept: number;
};

async function loadPinnedAndPositionedChats(
  client: Client,
  maxPositioned: number,
  options?: {
    /** Fire as soon as the ordered main-list head is long enough to paint. */
    onFirstPaint?: (chats: TdChat[], meta?: { listExhausted?: boolean }) => void;
    firstPaintCount?: number;
  },
): Promise<{ chats: TdChat[]; positionedComplete: boolean }> {
  const chatList = { _: "chatListMain" } as const;
  const firstPaintTarget = Math.max(8, options?.firstPaintCount ?? STABLE_TOP_FIRST_PAINT);
  const firstPaintStartedAt = Date.now();
  let firstPaintSent = false;
  let firstPaintCount = 0;

  const orderedFromSnap = async (
    snap: { chatIds: number[]; totalCount: number },
    listExhausted: boolean,
  ): Promise<OrderedMainBatch> => {
    // Hydrate only a buffer above the target — never walk every id with getChat.
    const hydrateCap =
      options?.onFirstPaint && !firstPaintSent
        ? Math.min(maxPositioned, firstPaintTarget + 16)
        : maxPositioned + 40;
    const hydrated = await hydrateChatsByIds(client, snap.chatIds, {
      maxChats: hydrateCap,
    });
    const byId = new Map<number, TdChat>();
    for (const chat of hydrated) byId.set(chat.id, chat);

    // Walk getChats ids in order — that order is authoritative (Telegram Desktop/Web).
    const ordered: TdChat[] = [];
    let positionedKept = 0;
    for (const chatId of snap.chatIds) {
      const chat = byId.get(chatId);
      if (!chat) continue;
      if (!shouldIncludeChatInList(chat)) continue;
      const pinned = isChatPinnedInMainList(chat);
      if (!pinned) {
        if (positionedKept >= maxPositioned) continue;
        positionedKept += 1;
      }
      ordered.push(chat);
    }
    return {
      chats: ordered,
      positionedKept,
      positionedComplete:
        listExhausted ||
        positionedKept >= maxPositioned ||
        (snap.totalCount > 0 && snap.chatIds.length >= snap.totalCount && positionedKept > 0),
    };
  };

  const minFirstPaintRows = Math.min(
    STABLE_TOP_MIN_FIRST_PAINT,
    firstPaintTarget,
  );
  const maybeFirstPaint = (visible: TdChat[], listExhausted = false) => {
    if (!options?.onFirstPaint || visible.length === 0) return;
    // Hold until the visible first page is ordered (20). A 2–3 row seed made
    // prod paint a short list, then lazy-fill while history owned the worker.
    const enough = visible.length >= minFirstPaintRows;
    const fallback =
      Date.now() - firstPaintStartedAt >= STABLE_TOP_FIRST_PAINT_FALLBACK_MS;
    if (!enough && !listExhausted && !fallback) return;
    const paintCount = Math.min(visible.length, firstPaintTarget);
    // Fallback may seed a short head. Re-fire when the ordered page grows so
    // HTTP is not stuck on that short seed until the full 500-row walk ends.
    if (firstPaintSent && paintCount <= firstPaintCount && !listExhausted) return;
    firstPaintSent = true;
    firstPaintCount = paintCount;
    options.onFirstPaint(visible.slice(0, paintCount), {
      listExhausted,
    });
  };

  // Load enough into TDLib memory, then snapshot from the start (no offsets).
  // Prior implementation hydrated every chat id every round just to count
  // positioned rows — that alone could take 20–30s before any seed.
  let loaded: OrderedMainBatch | null = null;
  for (let round = 0; round < 24; round += 1) {
    const snap = await getChatsSnapshot(client, chatList, maxPositioned + 100);
    if (snap.chatIds.length > 0) {
      const batch = await orderedFromSnap(snap, false);
      const visible = await omitHiddenPrivateChats(client, batch.chats);
      maybeFirstPaint(visible, batch.positionedComplete);
      if (batch.positionedKept >= maxPositioned || batch.positionedComplete) {
        loaded = { ...batch, chats: visible };
        break;
      }
    }
    try {
      await client.invoke({ _: "loadChats", chat_list: chatList, limit: 100 });
      await sleep(40);
    } catch (err) {
      if (isTdlibListExhaustedError(err)) {
        const exhaustedSnap = await getChatsSnapshot(client, chatList, maxPositioned + 100);
        const batch = await orderedFromSnap(exhaustedSnap, true);
        const visible = await omitHiddenPrivateChats(client, batch.chats);
        maybeFirstPaint(visible, true);
        loaded = { ...batch, chats: visible };
        break;
      }
      break;
    }
  }

  if (!loaded) {
    const finalSnap = await getChatsSnapshot(client, chatList, maxPositioned + 100);
    const batch = await orderedFromSnap(finalSnap, false);
    const visible = await omitHiddenPrivateChats(client, batch.chats);
    maybeFirstPaint(visible, true);
    loaded = { ...batch, chats: visible };
  } else if (!firstPaintSent) {
    maybeFirstPaint(loaded.chats, loaded.positionedComplete);
  }

  return {
    chats: loaded.chats,
    positionedComplete: loaded.positionedComplete,
  };
}

/**
 * Resolve missing folder icon names via `getChatFolder` /
 * `getChatFolderDefaultIconName` (TDLib chatFolderIcon.name).
 */
export async function refreshChatFolderIcons(
  client: Client,
  telegramUsername: string,
): Promise<boolean> {
  const state = getChatFoldersState(telegramUsername);
  if (state.folders.length === 0) return false;
  const patches: Array<{ id: number; iconName?: string | null; customEmojiId?: string | null }> =
    [];
  for (const folder of state.folders) {
    if (folder.iconName && folder.customEmojiId) continue;
    try {
      const tdFolder = (await client.invoke({
        _: "getChatFolder",
        chat_folder_id: folder.id,
      })) as {
        icon?: { name?: string } | null;
        name?: {
          text?: {
            text?: string;
            entities?: Array<{ type?: { _?: string; custom_emoji_id?: string | number } }>;
          };
        };
      };
      let iconName =
        normalizeTelegramChatFolderIconName(tdFolder.icon?.name ?? null) ?? folder.iconName;
      if (!iconName) {
        try {
          const def = (await client.invoke({
            _: "getChatFolderDefaultIconName",
            folder: tdFolder,
          })) as { name?: string };
          iconName = normalizeTelegramChatFolderIconName(def.name ?? null);
        } catch {
          /* default icon lookup is best-effort */
        }
      }
      let customEmojiId = folder.customEmojiId;
      const entities = tdFolder.name?.text?.entities;
      if ((!customEmojiId || !customEmojiId.trim()) && Array.isArray(entities)) {
        for (const entity of entities) {
          if (entity?.type?._ !== "textEntityTypeCustomEmoji") continue;
          const idRaw = entity.type.custom_emoji_id;
          if (typeof idRaw === "string" && idRaw.trim()) {
            customEmojiId = idRaw.trim();
            break;
          }
          if (typeof idRaw === "number" && Number.isFinite(idRaw) && idRaw > 0) {
            customEmojiId = String(Math.trunc(idRaw));
            break;
          }
        }
      }
      if (
        (iconName && iconName !== folder.iconName) ||
        (customEmojiId && customEmojiId !== folder.customEmojiId)
      ) {
        patches.push({ id: folder.id, iconName, customEmojiId });
      } else if (!folder.iconName && iconName) {
        patches.push({ id: folder.id, iconName });
      }
    } catch {
      /* folder may have been deleted */
    }
  }
  if (patches.length === 0) return false;
  const changed = patchChatFolderIcons(telegramUsername, patches);
  if (changed) bumpLiveChatRevision(telegramUsername);
  logGateway("chat_folder_icons_refreshed", {
    telegramUsername,
    patchCount: patches.length,
    changed,
  });
  return changed;
}

/**
 * Snapshot folder chat ids (membership + order) and merge any folder-only /
 * archive-in-folder dialogs into the live cache so the client folder strip can
 * paint the same set as official Telegram (not only the loaded main-list page).
 */
export async function refreshChatFolderMembershipSnapshots(
  client: Client,
  telegramUsername: string,
): Promise<number> {
  const folderIds = await resolveChatFolderIdsForSync(client, telegramUsername);
  if (folderIds.length === 0) return 0;
  let changedCount = 0;
  const liveIds = new Set(
    (getLiveChatList(telegramUsername) ?? []).map((row) => row.telegram_chat_id),
  );
  for (const folderId of folderIds) {
    const before = getChatFolderMemberIds(telegramUsername, folderId);
    let folderChats: TdChat[] = [];
    try {
      // Full exhaust + resnapshot (same path as main/archive) — not a 20-round cap.
      folderChats = await loadChatsFromList(
        client,
        { _: "chatListFolder", chat_folder_id: folderId },
        { telegramUsername },
      );
    } catch (err) {
      logGateway("chat_folder_membership_load_warning", {
        telegramUsername,
        folderId,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    const after = getChatFolderMemberIds(telegramUsername, folderId);
    if (
      before.length !== after.length ||
      before.some((id, index) => id !== after[index])
    ) {
      changedCount += 1;
    }
    const missingTd = folderChats.filter((chat) => !liveIds.has(chat.id));
    for (const chat of missingTd) liveIds.add(chat.id);
    // Membership can list ids hydrate missed — pull those too.
    const stillMissingIds = after.filter((id) => !liveIds.has(id));
    if (stillMissingIds.length > 0) {
      const extra = await hydrateChatsByIds(client, stillMissingIds);
      for (const chat of extra) {
        if (liveIds.has(chat.id)) continue;
        liveIds.add(chat.id);
        missingTd.push(chat);
      }
    }
    if (missingTd.length > 0) {
      try {
        const visible = await omitHiddenPrivateChats(client, missingTd);
        if (visible.length > 0) {
          const rows = await buildLiveRowsForChats(client, visible, {
            skipMemberCounts: true,
            telegramUsername,
          });
          if (!messengerClientStillOwnsCache(telegramUsername, client)) return;
          mergeLiveChatRows(telegramUsername, rows);
          changedCount += 1;
          logGateway("chat_folder_members_merged_to_live", {
            telegramUsername,
            folderId,
            merged: rows.length,
            membershipCount: after.length,
          });
        }
      } catch (err) {
        logGateway("chat_folder_members_merge_warning", {
          telegramUsername,
          folderId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  try {
    if (await refreshChatFolderIcons(client, telegramUsername)) {
      changedCount += 1;
    }
  } catch {
    /* icons are best-effort */
  }
  if (changedCount > 0) {
    bumpLiveChatRevision(telegramUsername);
  }
  logGateway("chat_folder_membership_refreshed", {
    telegramUsername,
    folderCount: folderIds.length,
    changedCount,
    liveCached: liveIds.size,
  });
  return changedCount;
}

const folderStripRecoverInFlight = new Set<string>();

/**
 * When `updateChatFolders` was missed and the strip is empty, kick a probe +
 * membership refresh once per user (idempotent while in flight).
 */
export function scheduleChatFolderStripRecovery(
  client: Client,
  telegramUsername: string,
): void {
  const user = telegramUsername.trim();
  if (!user || getChatFolderIds(user).length > 0) return;
  if (folderStripRecoverInFlight.has(user)) return;
  folderStripRecoverInFlight.add(user);
  void refreshChatFolderMembershipSnapshots(client, user)
    .catch((err) => {
      logGateway("chat_folder_strip_recovery_warning", {
        telegramUsername: user,
        message: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      folderStripRecoverInFlight.delete(user);
    });
}

async function loadChatsFromList(
  client: Client,
  chatList: TdChatListRef,
  options?: {
    maxChats?: number;
    skipExhaust?: boolean;
    telegramUsername?: string | null;
  },
): Promise<TdChat[]> {
  const maxChats = options?.maxChats;
  const wantLimit = maxChats != null ? Math.max(maxChats, 20) : GET_CHATS_FULL_LIMIT;

  if (options?.skipExhaust !== true) {
    const loadResult = await loadChatsUntilExhausted(client, chatList);
    logGateway("load_chats_from_list_exhausted", {
      chatList,
      exhausted: loadResult.exhausted,
      loadRounds: loadResult.rounds,
    });
    await sleep(100);
  }

  let snap = await getChatsSnapshot(client, chatList, wantLimit);
  // If TDLib reports more chats than returned, keep loading then re-snapshot.
  for (let retry = 0; retry < 30 && snap.totalCount > snap.chatIds.length; retry += 1) {
    const again = await loadChatsUntilExhausted(client, chatList, { maxRounds: 40 });
    await sleep(80);
    snap = await getChatsSnapshot(client, chatList, wantLimit);
    logGateway("load_chats_from_list_resnapshot", {
      chatList,
      retry,
      returned: snap.chatIds.length,
      totalCount: snap.totalCount,
      exhausted: again.exhausted,
    });
    if (again.exhausted && snap.chatIds.length >= snap.totalCount) break;
    if (again.exhausted && retry >= 2) break;
  }

  const folderUser = options?.telegramUsername?.trim() || "";
  if (
    folderUser &&
    chatList._ === "chatListFolder" &&
    typeof chatList.chat_folder_id === "number"
  ) {
    // Authoritative folder membership + order for the Messages folder strip.
    const membershipChanged = setChatFolderMemberIds(
      folderUser,
      chatList.chat_folder_id,
      snap.chatIds,
    );
    if (membershipChanged) {
      // Clients refetch so folderChatIds / chat_folder_ids update even when
      // every folder chat was already present on the main list.
      bumpLiveChatRevision(folderUser);
    }
  }

  const chats = await hydrateChatsByIds(client, snap.chatIds, { maxChats });
  logGateway("load_chats_from_list_done", {
    chatList,
    returnedIds: snap.chatIds.length,
    totalCount: snap.totalCount,
    hydrated: chats.length,
    maxChats: maxChats ?? null,
  });
  return chats;
}

async function openPrivateChatsForUserIds(client: Client, userIds: number[]): Promise<TdChat[]> {
  const chats: TdChat[] = [];
  for (const userId of userIds) {
    if (!Number.isFinite(userId) || userId <= 0) continue;
    try {
      const chat = (await client.invoke({
        _: "createPrivateChat",
        user_id: userId,
        force: true,
      })) as TdChat;
      chats.push(chat);
    } catch {
      /* chat may be unavailable */
    }
  }
  return chats;
}

async function discoverPrivateChatsByContactSearch(
  client: Client,
  queries: readonly string[],
): Promise<TdChat[]> {
  const userIds = new Set<number>();
  for (const query of queries) {
    const trimmed = query.trim();
    if (!trimmed) continue;
    try {
      const result = (await client.invoke({
        _: "searchContacts",
        query: trimmed,
        limit: 30,
      })) as { user_ids?: number[] };
      for (const userId of result.user_ids ?? []) {
        if (Number.isFinite(userId) && userId > 0) userIds.add(userId);
      }
    } catch {
      /* skip failed query */
    }
  }
  return openPrivateChatsForUserIds(client, [...userIds]);
}

async function discoverPrivateChatsByChatSearch(
  client: Client,
  queries: readonly string[],
): Promise<TdChat[]> {
  const collected = new Map<number, TdChat>();
  for (const query of queries) {
    const trimmed = query.trim();
    if (!trimmed) continue;
    try {
      // TDLib `searchChats` is offline query+limit only (no chat_list).
      const result = (await client.invoke({
        _: "searchChats",
        query: trimmed,
        limit: 20,
      })) as { chat_ids?: number[] };
      for (const chatId of result.chat_ids ?? []) {
        if (collected.has(chatId)) continue;
        try {
          const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
          collected.set(chatId, chat);
        } catch {
          /* skip unreadable chat */
        }
      }
    } catch {
      /* skip failed search */
    }
  }
  return [...collected.values()];
}

async function loadForcedPrivateChats(client: Client): Promise<TdChat[]> {
  return openPrivateChatsForUserIds(client, specialUserForceIncludedPeerUserIds());
}

async function loadSupplementaryPrivateChats(client: Client): Promise<TdChat[]> {
  const merged = new Map<number, TdChat>();

  for (const chat of await loadForcedPrivateChats(client)) {
    merged.set(chat.id, chat);
  }

  for (const chat of await discoverPrivateChatsByContactSearch(client, SUPPLEMENTARY_CONTACT_SEARCH_QUERIES)) {
    merged.set(chat.id, chat);
  }

  return [...merged.values()];
}

type LoadAllChatsOptions = {
  maxMainChats?: number | null;
  includeArchive?: boolean;
  includeSupplementarySearch?: boolean;
  includeFolders?: boolean;
  telegramUsername?: string;
};

async function loadAllChats(client: Client, options?: LoadAllChatsOptions): Promise<TdChat[]> {
  const collected = new Map<number, TdChat>();
  const merge = (chats: TdChat[]) => {
    for (const chat of chats) collected.set(chat.id, chat);
  };

  merge(
    await loadChatsFromList(
      client,
      { _: "chatListMain" },
      options?.maxMainChats != null ? { maxChats: options.maxMainChats } : undefined,
    ),
  );

  // Always pull archive + folders when requested — a main-list cap must not drop them
  // (tdesktop account unread includes archived / folder-only dialogs).
  if (options?.includeArchive !== false) {
    merge(await loadChatsFromList(client, { _: "chatListArchive" }));
  }

  if (options?.includeFolders !== false) {
    const folderIds = await resolveChatFolderIdsForSync(client, options?.telegramUsername);
    logGateway("load_all_chats_folders", {
      telegramUsername: options?.telegramUsername ?? null,
      folderCount: folderIds.length,
      folderIds,
    });
    for (const folderId of folderIds) {
      merge(
        await loadChatsFromList(
          client,
          {
            _: "chatListFolder",
            chat_folder_id: folderId,
          },
          { telegramUsername: options?.telegramUsername ?? null },
        ),
      );
    }
  }

  if (options?.includeSupplementarySearch === false) {
    merge(await loadForcedPrivateChats(client));
  } else {
    merge(await loadSupplementaryPrivateChats(client));
  }

  const saved = await ensureSavedMessagesChat(client);
  if (saved) merge([saved]);

  const selfUserId = await resolveMyUserId(client);
  const allowSupplementaryPrivate = options?.includeSupplementarySearch !== false;
  const listed = filterChatsForList([...collected.values()], {
    allowSupplementaryPrivate,
    includeUnpositioned: allowSupplementaryPrivate,
    selfUserId,
  });
  return omitHiddenPrivateChats(client, listed, { selfUserId });
}

function mimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

async function waitForLocalFile(client: Client, fileId: number): Promise<TdFile | null> {
  const deadline = Date.now() + AVATAR_DOWNLOAD_TIMEOUT_MS;
  let syncAttempted = false;

  while (Date.now() < deadline) {
    try {
      const file = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
      if (file.local?.is_downloading_completed && file.local.path) return file;

      if (!file.local?.is_downloading_active && !file.local?.is_downloading_completed) {
        await client.invoke({
          _: "downloadFile",
          file_id: fileId,
          priority: 16,
          offset: 0,
          limit: 0,
          synchronous: syncAttempted,
        });
        syncAttempted = true;
        const refreshed = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
        if (refreshed.local?.is_downloading_completed && refreshed.local.path) return refreshed;
      }
    } catch {
      /* keep polling */
    }
    await sleep(150);
  }
  return null;
}

async function downloadChatAvatarBytes(
  client: Client,
  chat: TdChat,
): Promise<{ data: Buffer; mime: string } | typeof TELEGRAM_THREAD_NO_AVATAR | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let current = chat;
    if (attempt > 0) {
      try {
        current = (await client.invoke({ _: "getChat", chat_id: chat.id })) as TdChat;
        await sleep(250 * attempt);
      } catch {
        continue;
      }
    }

    const fileIds = [current.photo?.small?.id, current.photo?.big?.id].filter(
      (id): id is number => typeof id === "number",
    );
    if (fileIds.length === 0) {
      // Video / custom-emoji faces often have no JPEG sizes. Don't hard-miss
      // them — the animated avatar endpoint hydrates the loop instead.
      if (chatPhotoHasLoopingVisual(current.photo)) return null;
      return TELEGRAM_THREAD_NO_AVATAR;
    }

    for (const fileId of fileIds) {
      try {
        let file = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
        const useSync = attempt >= 1;
        if (!file?.local?.is_downloading_completed || !file.local.path) {
          await client.invoke({
            _: "downloadFile",
            file_id: fileId,
            priority: 16,
            offset: 0,
            limit: 0,
            synchronous: useSync,
          });
          if (!useSync) {
            file = (await waitForLocalFile(client, fileId)) ?? undefined;
          } else {
            file = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
          }
        }
        const filePath = file?.local?.path;
        if (!filePath) continue;
        const buf = await fs.promises.readFile(filePath);
        if (buf.length === 0) continue;
        return { data: buf, mime: mimeFromPath(filePath) };
      } catch {
        /* try next size / attempt */
      }
    }
  }
  return null;
}

async function resolveChatAvatarUrl(client: Client, chat: TdChat): Promise<string | null> {
  const result = await downloadChatAvatarBytes(client, chat);
  if (result === TELEGRAM_THREAD_NO_AVATAR) return TELEGRAM_THREAD_NO_AVATAR;
  if (!result) return null;
  return `data:${result.mime};base64,${result.data.toString("base64")}`;
}

export async function readChatAvatarBytes(
  client: Client,
  chatId: number,
): Promise<{ data: Buffer; mime: string } | typeof TELEGRAM_THREAD_NO_AVATAR | null> {
  try {
    const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
    return downloadChatAvatarBytes(client, chat);
  } catch {
    return null;
  }
}

type TdUserProfile = {
  profile_photo?: { small?: { id?: number }; big?: { id?: number } };
};

function profilePhotoFileIds(user: TdUserProfile): number[] {
  return [user.profile_photo?.small?.id, user.profile_photo?.big?.id].filter(
    (id): id is number => typeof id === "number" && id > 0,
  );
}

/** File ids from getUserFullInfo / getUserProfilePhotos ChatPhoto (sizes or small/big). */
function fileIdsFromResolvedChatPhoto(photo: Record<string, unknown>): number[] {
  const fromSizes = listPhotoSizeCandidates({ photo }).map((row) => row.fileId);
  if (fromSizes.length > 0) return fromSizes;
  const ids: number[] = [];
  for (const key of ["small", "big"] as const) {
    const node = photo[key];
    if (!node || typeof node !== "object") continue;
    const rec = node as { id?: unknown; file?: { id?: unknown } };
    const raw = rec.id ?? rec.file?.id;
    const id = typeof raw === "bigint" ? Number(raw) : Number(raw);
    if (Number.isFinite(id) && id > 0) ids.push(Math.trunc(id));
  }
  return ids;
}

async function downloadUserProfilePhotoBytes(
  client: Client,
  fileIds: number[],
): Promise<{ data: Buffer; mime: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(250 * attempt);
    for (const fileId of fileIds) {
      try {
        let file: TdFile | undefined = (await client.invoke({
          _: "getFile",
          file_id: fileId,
        })) as TdFile;
        const useSync = attempt >= 1;
        if (!file?.local?.is_downloading_completed || !file.local.path) {
          await client.invoke({
            _: "downloadFile",
            file_id: fileId,
            priority: 16,
            offset: 0,
            limit: 0,
            synchronous: useSync,
          });
          if (!useSync) {
            file = (await waitForLocalFile(client, fileId)) ?? undefined;
          } else {
            file =
              (await waitForLocalFile(client, fileId)) ??
              ((await client.invoke({ _: "getFile", file_id: fileId })) as TdFile);
          }
        }
        const filePath = file?.local?.path;
        if (!filePath) continue;
        const buf = await fs.promises.readFile(filePath);
        if (buf.length === 0) continue;
        return { data: buf, mime: mimeFromPath(filePath) };
      } catch {
        /* try next size / attempt */
      }
    }
  }
  return null;
}

export async function readUserAvatarBytes(
  client: Client,
  userId: number,
): Promise<{ data: Buffer; mime: string } | typeof TELEGRAM_THREAD_NO_AVATAR | null> {
  try {
    let user = (await client.invoke({ _: "getUser", user_id: userId })) as TdUserProfile;
    let fileIds = profilePhotoFileIds(user);

    // Voice-roster peers are often cold in TDLib: getUser returns without
    // profile_photo until the private chat is opened (same as Desktop).
    if (fileIds.length === 0) {
      try {
        await client.invoke({
          _: "createPrivateChat",
          user_id: userId,
          force: false,
        });
      } catch {
        /* deleted / inaccessible — fall through */
      }
      try {
        user = (await client.invoke({ _: "getUser", user_id: userId })) as TdUserProfile;
        fileIds = profilePhotoFileIds(user);
      } catch {
        /* keep empty fileIds */
      }
    }

    // Full-info / profile-photos path: cold voice peers often have ChatPhoto on
    // getUserFullInfo while user.profile_photo is still empty → sticky 404s and
    // letter tiles on the voice preview strip.
    if (fileIds.length === 0) {
      try {
        const fullPhoto = await resolveUserChatPhoto(client, userId);
        if (fullPhoto) fileIds = fileIdsFromResolvedChatPhoto(fullPhoto);
      } catch {
        /* keep empty fileIds */
      }
    }

    if (fileIds.length > 0) {
      const downloaded = await downloadUserProfilePhotoBytes(client, fileIds);
      if (downloaded) return downloaded;
      // Photo ids exist but download failed — retryable, not a hard no-avatar.
      return null;
    }

    // Private chat id equals user id; chat.photo is sometimes populated first.
    const chatBytes = await readChatAvatarBytes(client, userId);
    if (chatBytes && chatBytes !== TELEGRAM_THREAD_NO_AVATAR) return chatBytes;
    if (chatBytes === TELEGRAM_THREAD_NO_AVATAR) return TELEGRAM_THREAD_NO_AVATAR;
    // Undetermined (TDLib miss / race) — 503 so the client retries, not sticky 404.
    return null;
  } catch {
    // Transient TDLib / session errors should 503, not sticky 404.
    return null;
  }
}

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

export async function persistMtprotoConnection(
  client: Client,
  telegramUsername: string,
): Promise<void> {
  let telegramUserId: number | null = null;
  try {
    const me = (await client.invoke({ _: "getMe" })) as { id?: number };
    if (typeof me.id === "number") telegramUserId = me.id;
  } catch {
    /* ignore */
  }

  const dbPath = getTdlibUserDir(telegramUsername);
  await upsertMtprotoSession({
    telegramUsername,
    telegramUserId,
    tdlibDbPath: dbPath,
    status: "active",
  });
  await markTelegramMessagesConnected(telegramUsername);
}

export async function refreshLiveChatFromTdlib(
  client: Client,
  telegramUsername: string,
  chatId: number,
): Promise<void> {
  const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  const { subtitle, subtitleSegments } = await resolveLastMessagePreviewPayload(client, chat);
  const avatarUrl = await resolveChatAvatarUrl(client, chat);
  patchLiveChatFromTdlib(telegramUsername, chat, {
    subtitle,
    subtitle_segments: subtitleSegments,
    avatar_url: avatarUrl,
    last_message: chat.last_message ?? null,
  });
}

export async function refreshLiveChats(
  client: Client,
  telegramUsername: string,
  chatIds: number[],
): Promise<number> {
  let refreshed = 0;
  for (const chatId of chatIds) {
    try {
      await refreshLiveChatFromTdlib(client, telegramUsername, chatId);
      refreshed += 1;
    } catch {
      /* skip unreadable chat */
    }
  }
  if (refreshed > 0) await touchMtprotoSync(telegramUsername);
  return refreshed;
}

async function enrichChatRow(
  client: Client,
  chat: TdChat,
  subtitle: string | null,
  avatarUrl: string | null,
): Promise<{ subtitle: string | null; avatarUrl: string | null }> {
  let nextSubtitle = subtitle;
  let nextAvatar = avatarUrl;
  if (!nextSubtitle) {
    nextSubtitle = await resolveLastMessagePreview(client, chat);
  }
  if (!nextAvatar) {
    nextAvatar = await resolveChatAvatarUrl(client, chat);
  }
  return { subtitle: nextSubtitle, avatarUrl: nextAvatar };
}

function resolveChatEmojiStatusCustomId(
  chat: TdChat,
  peerEmojiStatusId: string | null,
): string | null {
  if (isPrivateTdChat(chat)) return peerEmojiStatusId;
  return emojiStatusCustomIdFromChat(chat) ?? peerEmojiStatusId;
}

async function resolvePeerProfile(
  client: Client,
  chat: TdChat,
): Promise<{
  presence: { kind: LiveChatRow["presence_kind"]; at: string | null } | null;
  emojiStatusCustomEmojiId: string | null;
  username: string | null;
  accentColorLight: string | null;
  accentColorDark: string | null;
  isBot: boolean;
  hasMainWebApp: boolean;
  hasAnimation: boolean;
}> {
  const peerUserId = peerUserIdFromChat(chat);
  if (peerUserId == null) {
    return {
      presence: null,
      emojiStatusCustomEmojiId: null,
      username: null,
      accentColorLight: null,
      accentColorDark: null,
      isBot: false,
      hasMainWebApp: false,
      hasAnimation: false,
    };
  }
  try {
    const user = (await client.invoke({ _: "getUser", user_id: peerUserId })) as {
      status?: unknown;
      emoji_status?: unknown;
      username?: string;
      usernames?: { active_usernames?: string[]; editable_username?: string };
      type?: { _?: string; has_main_web_app?: boolean };
      profile_photo?: { has_animation?: boolean; hasAnimation?: boolean };
      profilePhoto?: { has_animation?: boolean; hasAnimation?: boolean };
    };
    const profile = userProfileFromTdUser(user);
    const hasMainWebApp =
      user.type?._ === "userTypeBot" && Boolean(user.type.has_main_web_app);
    const photo = user.profile_photo ?? user.profilePhoto;
    return {
      presence: presenceFromTdlibStatus(user.status),
      emojiStatusCustomEmojiId: profile.emoji_status_custom_emoji_id,
      username: usernameFromTdUser(user),
      accentColorLight: profile.accent_color_light,
      accentColorDark: profile.accent_color_dark,
      isBot: profile.is_bot,
      hasMainWebApp,
      hasAnimation: photo?.has_animation === true || photo?.hasAnimation === true,
    };
  } catch {
    return {
      presence: null,
      emojiStatusCustomEmojiId: null,
      username: null,
      accentColorLight: null,
      accentColorDark: null,
      isBot: false,
      hasMainWebApp: false,
      hasAnimation: false,
    };
  }
}

/** Backfill peer emoji statuses for private chats missing them in the live cache. */
export async function refreshPeerEmojiStatus(
  client: Client,
  telegramUsername: string,
  peerUserId: number,
): Promise<boolean> {
  try {
    const user = (await client.invoke({ _: "getUser", user_id: peerUserId })) as unknown;
    const profile = userProfileFromTdUser(user);
    patchLiveChatEmojiStatus(
      telegramUsername,
      peerUserId,
      profile.emoji_status_custom_emoji_id,
      profile.accent_color_light,
      profile.accent_color_dark,
    );
    return true;
  } catch {
    return false;
  }
}

/** Backfill peer emoji statuses for private chats missing them in the live cache. */
export async function refreshMissingPeerEmojiStatuses(
  client: Client,
  telegramUsername: string,
  maxPeers = 24,
): Promise<number> {
  const rows = getLiveChatList(telegramUsername);
  if (!rows?.length) return 0;

  let refreshed = 0;
  for (const row of rows) {
    if (refreshed >= maxPeers) break;
    const peerUserId = row.peer_user_id;
    if (peerUserId == null) continue;
    try {
      const user = (await client.invoke({ _: "getUser", user_id: peerUserId })) as unknown;
      const profile = userProfileFromTdUser(user);
      patchLiveChatEmojiStatus(
        telegramUsername,
        peerUserId,
        profile.emoji_status_custom_emoji_id,
        profile.accent_color_light,
        profile.accent_color_dark,
      );
      refreshed += 1;
    } catch {
      /* per-peer fetch may fail for deleted users */
    }
  }
  return refreshed;
}

/** Backfill member counts for group / channel rows missing them in the live cache. */
export async function refreshMissingMemberCounts(
  client: Client,
  telegramUsername: string,
  maxChats = 32,
): Promise<number> {
  const rows = getLiveChatList(telegramUsername);
  if (!rows?.length) return 0;

  let refreshed = 0;
  for (const row of rows) {
    if (refreshed >= maxChats) break;
    const kind = row.chat_kind;
    const isPrivate =
      kind === "private" || (kind == null && row.peer_user_id != null);
    if (isPrivate) continue;
    if (row.member_count != null && row.member_count > 0 && kind != null) continue;
    try {
      const chat = (await client.invoke({ _: "getChat", chat_id: row.telegram_chat_id })) as TdChat;
      const chatKind = chatKindFromTdChat(chat);
      const count = await memberCountFromChat(client, chat);
      patchLiveChatMemberMeta(telegramUsername, row.telegram_chat_id, {
        member_count: count,
        chat_kind: chatKind,
      });
      refreshed += 1;
    } catch {
      /* per-chat fetch may fail for deleted chats */
    }
  }
  return refreshed;
}

export async function syncChatThreads(
  client: Client,
  telegramUsername: string,
  options?: SyncChatThreadsOptions,
): Promise<number> {
  const maxPositioned = options?.maxMainChats ?? null;
  /** First Telegram-style page: pins + top of main list only (no archive/folders). */
  const isStableTopPage = maxPositioned === STABLE_TOP_CHAT_PAGE_LIMIT;

  // Restore + client resync often race; join so the second caller does not wipe
  // a half-seeded ordered top and restart the slow TDLib walk.
    if (isStableTopPage) {
    const pending = stableTopSyncInflight.get(telegramUsername);
    if (pending && pending.client === client) {
      logGateway("sync_chat_threads_stable_top_join", { telegramUsername });
      return pending.promise;
    }
  }

  const run = runSyncChatThreads(client, telegramUsername, options);
  if (isStableTopPage) {
    stableTopSyncInflight.set(telegramUsername, { client, promise: run });
    void run.finally(() => {
      if (stableTopSyncInflight.get(telegramUsername)?.promise === run) {
        stableTopSyncInflight.delete(telegramUsername);
      }
    });
  }
  return run;
}

async function runSyncChatThreads(
  client: Client,
  telegramUsername: string,
  options?: SyncChatThreadsOptions,
): Promise<number> {
  if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
  const selfUserId = await resolveMyUserId(client);
  if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
  setLiveChatSelfUserId(telegramUsername, selfUserId);

  const maxPositioned = options?.maxMainChats ?? null;
  /** First Telegram-style page: pins + top of main list only (no archive/folders). */
  const isStableTopPage = maxPositioned === STABLE_TOP_CHAT_PAGE_LIMIT;
  let chats: TdChat[];
  let positionedComplete = false;

  if (maxPositioned != null) {
    // Hold HTTP until we intentionally seed — first-paint callback flips ready early.
    if (isStableTopPage) {
      resetChatListSyncMeta(telegramUsername, {
        positionedComplete: false,
        tier3Available: false,
        stableTopReady: false,
      });
    }
    const loaded = await loadPinnedAndPositionedChats(client, maxPositioned, {
      firstPaintCount: STABLE_TOP_FIRST_PAINT,
      onFirstPaint: isStableTopPage
        ? (partial, meta) => {
            // Desktop paints dialogs before peer photos — titles + sync last-message
            // text. Any ordered first paint must flip ready so HTTP serves those
            // rows. Holding ready until 20 left prod on empty `chats: []` while
            // open-chat history waited on the first-screen gate.
            if (!messengerClientStillOwnsCache(telegramUsername, client)) return;
            seedLiveChatList(
              telegramUsername,
              buildSkeletonLiveRows(partial, selfUserId, { telegramUsername }),
            );
            const ready = partial.length > 0 || meta?.listExhausted === true;
            if (ready) setStableTopReady(telegramUsername, true);
            logGateway("sync_chat_threads_first_paint", {
              telegramUsername,
              chatCount: partial.length,
              target: STABLE_TOP_FIRST_PAINT,
              stableTopReady: ready,
              listExhausted: meta?.listExhausted === true,
            });
          }
        : undefined,
    });
    chats = loaded.chats;
    positionedComplete = loaded.positionedComplete;
    // Always surface Saved Messages on the first page (create if missing).
    const saved = await ensureSavedMessagesChat(client);
    if (saved && !chats.some((c) => c.id === saved.id)) {
      chats = [...chats, saved];
    }
    // Archive/folders belong on the full sync pass — mixing them into the first
    // page lets non-top dialogs paint before the main-list head (unlike Desktop/Web).
    if (!isStableTopPage && options?.includeArchive !== false) {
      const archiveChats = await loadChatsFromList(client, { _: "chatListArchive" });
      const seen = new Set(chats.map((c) => c.id));
      for (const chat of archiveChats) {
        if (!seen.has(chat.id)) {
          seen.add(chat.id);
          chats.push(chat);
        }
      }
    }
    if (!isStableTopPage) {
      // Folder-only dialogs are absent from chatListMain — merge them so the flat
      // list / unread total match tdesktop (folders + archive + main).
      const folderIds = await resolveChatFolderIdsForSync(client, telegramUsername);
      const seen = new Set(chats.map((c) => c.id));
      for (const folderId of folderIds) {
        const folderChats = await loadChatsFromList(
          client,
          {
            _: "chatListFolder",
            chat_folder_id: folderId,
          },
          { telegramUsername },
        );
        for (const chat of folderChats) {
          if (!seen.has(chat.id)) {
            seen.add(chat.id);
            chats.push(chat);
          }
        }
      }
    }
    if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
    // Preserve any prior stableTopReady from a concurrent sync — never clear it here.
    resetChatListSyncMeta(telegramUsername, {
      positionedComplete,
      tier3Available: !isStableTopPage,
    });
  } else {
    chats = await loadAllChats(client, {
      maxMainChats: options?.maxMainChats ?? null,
      includeArchive: options?.includeArchive,
      includeSupplementarySearch: options?.includeSupplementarySearch,
      telegramUsername,
    });
    positionedComplete = true;
    if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
    // Keep a prior ordered-top ready flag so the painted list does not blank mid full sync.
    resetChatListSyncMeta(telegramUsername, {
      positionedComplete: true,
      tier3Available: true,
    });
  }

  // Stable top: seed the full ordered page as title+preview skeletons (Desktop
  // paints before loadPeerPhotos), flip ready, then enrich avatars in background.
  if (isStableTopPage) {
    setPositionedComplete(telegramUsername, positionedComplete);
    setTier3Available(telegramUsername, true);
    await touchMtprotoSync(telegramUsername);
    const skipMembers = options?.skipMemberCounts === true;
    if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
    if (chats.length > 0) {
      seedLiveChatList(
        telegramUsername,
        buildSkeletonLiveRows(chats, selfUserId, { telegramUsername }),
      );
      setStableTopReady(telegramUsername, true);
      logGateway("sync_chat_threads_done", {
        telegramUsername,
        chatCount: chats.length,
        rowCount: chats.length,
        maxMainChats: options?.maxMainChats ?? null,
        positionedComplete,
        includeArchive: false,
        replaceCache: options?.replaceCache !== false,
        stableTopSkeletonOnly: true,
        stableTopVisibleEnrich: 0,
      });
      const enrichClient = client;
      const enrichUsername = telegramUsername;
      const enrichChats = chats;
      void (async () => {
        try {
          const visibleChats = enrichChats.slice(0, STABLE_TOP_VISIBLE_ENRICH);
          const restChats = enrichChats.slice(STABLE_TOP_VISIBLE_ENRICH);
          if (visibleChats.length > 0) {
            const visibleRows = await buildLiveRowsForChats(enrichClient, visibleChats, {
              skipMemberCounts: skipMembers,
              preserveListIndexOrder: true,
              telegramUsername: enrichUsername,
            });
            if (!messengerClientStillOwnsCache(enrichUsername, enrichClient)) return;
            mergeLiveChatRows(enrichUsername, visibleRows);
          }
          if (restChats.length > 0) {
            const restRows = await buildLiveRowsForChats(enrichClient, restChats, {
              skipMemberCounts: skipMembers,
              preserveListIndexOrder: true,
              telegramUsername: enrichUsername,
            });
            if (!messengerClientStillOwnsCache(enrichUsername, enrichClient)) return;
            mergeLiveChatRows(enrichUsername, restRows);
          }
        } catch (err) {
          logGateway("sync_chat_threads_deferred_enrich_warning", {
            telegramUsername: enrichUsername,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    } else {
      setStableTopReady(telegramUsername, positionedComplete);
      logGateway("sync_chat_threads_done", {
        telegramUsername,
        chatCount: 0,
        rowCount: 0,
        maxMainChats: options?.maxMainChats ?? null,
        positionedComplete,
        includeArchive: false,
        replaceCache: options?.replaceCache !== false,
        stableTopSkeletonOnly: true,
        stableTopVisibleEnrich: 0,
      });
    }
    // Folder strip filtering needs membership ids even on the first-paint path.
    void refreshChatFolderMembershipSnapshots(client, telegramUsername).catch((err) => {
      logGateway("chat_folder_membership_refresh_warning", {
        telegramUsername,
        message: err instanceof Error ? err.message : String(err),
      });
    });
    return chats.length;
  }

  const liveRows = await buildLiveRowsForChats(client, chats, {
    skipMemberCounts: options?.skipMemberCounts === true,
    preserveListIndexOrder: false,
    telegramUsername,
  });
  if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;

  if (options?.replaceCache === false) {
    mergeLiveChatRows(telegramUsername, liveRows);
  } else {
    const existingCount = getLiveChatList(telegramUsername)?.length ?? 0;
    if (existingCount === 0 || liveRows.length >= existingCount) {
      seedLiveChatList(telegramUsername, liveRows);
    } else {
      logGateway("sync_chat_threads_merge_instead_of_shrink", {
        telegramUsername,
        existingCount,
        newCount: liveRows.length,
      });
      mergeLiveChatRows(telegramUsername, liveRows);
    }
  }
  setPositionedComplete(telegramUsername, positionedComplete);
  // Ordered TDLib snapshot is ready — clients may paint (even if more pages remain).
  if (liveRows.length > 0 || positionedComplete) {
    setStableTopReady(telegramUsername, true);
  }
  if (options?.includeArchive !== false) {
    setArchiveListReady(telegramUsername, true);
  }
  // Full main/archive/folder sync: allow one supplementary (tier-3) pass, then
  // syncUnpositionedChatBatch clears the flag when exhausted.
  if (positionedComplete) {
    resetTier3ListCursor(telegramUsername);
  }
  setTier3Available(telegramUsername, true);
  await touchMtprotoSync(telegramUsername);

  logGateway("sync_chat_threads_done", {
    telegramUsername,
    chatCount: chats.length,
    rowCount: liveRows.length,
    maxMainChats: options?.maxMainChats ?? null,
    positionedComplete,
    includeArchive: options?.includeArchive !== false,
    replaceCache: options?.replaceCache !== false,
  });

  return chats.length;
}

function buildSkeletonLiveRows(
  chats: TdChat[],
  selfUserId: number | null = null,
  options?: { listIndexOffset?: number; telegramUsername?: string | null },
): Omit<LiveChatRow, "revision">[] {
  const listIndexOffset = Math.max(0, options?.listIndexOffset ?? 0);
  const telegramUsername = options?.telegramUsername?.trim() || "";
  const rows: Omit<LiveChatRow, "revision">[] = [];
  for (let i = 0; i < chats.length; i++) {
    const chat = chats[i];
    const tier = chatListTier(chat, { selfUserId });
    if (tier === "excluded") continue;
    if (shouldOmitEmptyDialog(chat, { selfUserId })) continue;
    const peerUserId = peerUserIdFromChat(chat);
    // Sync text from last_message — no TDLib round-trip. Avatars stay null until enrich.
    const syncSubtitle = previewFromMessage(chat.last_message) ?? "";
    rows.push({
      telegram_chat_id: chat.id,
      title: chatTitle(chat),
      subtitle: syncSubtitle,
      avatar_url: null,
      profile_photo: profilePhotoMarkupFromTdChatPhoto(chat.photo),
      last_message_at: lastMessageAtIso(chat),
      unread_count: normalizeUnreadCount(chat),
      peer_user_id: peerUserId,
      peer_username: peerUsernameFromChat(chat),
      chat_username: chatUsernameFromChat(chat),
      chat_kind: chatKindFromTdChat(chat),
      member_count: null,
      peer_emoji_status_custom_emoji_id: null,
      peer_accent_color_light: null,
      peer_accent_color_dark: null,
      peer_is_bot: null,
      peer_has_main_web_app: null,
      presence_kind: null,
      presence_at: null,
      chat_action: null,
      chat_action_user_id: null,
      chat_action_user_name: null,
      chat_action_expires_at: null,
      last_read_outbox_message_id: lastReadOutboxMessageIdFromChat(chat),
      last_read_inbox_message_id: lastReadInboxMessageIdFromChat(chat),
      ...lastMessageListRowMetaFromChat(chat, null),
      ...(() => {
        const inArchive = isArchiveOnlyChat(chat);
        return {
          in_archive: inArchive,
          is_pinned: inArchive ? isChatPinnedInArchiveList(chat) : isChatPinnedInMainList(chat),
          pin_order: resolvePinOrder({
            chatOrder: inArchive ? archiveListOrderKey(chat) : mainListOrderKey(chat),
            listIndex: listIndexOffset + i,
          }),
          chat_folder_ids: telegramUsername
            ? mergeChatFolderIds(telegramUsername, chat.id, chatFolderIdsFromTdChat(chat))
            : chatFolderIdsFromTdChat(chat),
        };
      })(),
      ...voiceChatFromTdChat(chat),
      list_tier: tier,
      is_saved_messages: isSavedMessagesPeer(peerUserId, selfUserId),
    });
  }
  return rows;
}

async function buildLiveRowsForChats(
  client: Client,
  chats: TdChat[],
  options?: {
    skipMemberCounts?: boolean;
    preserveListIndexOrder?: boolean;
    /** Chats came from chatListArchive — keep them archived even if TDLib also lists main. */
    forceInArchive?: boolean;
    telegramUsername?: string | null;
  },
): Promise<Omit<LiveChatRow, "revision">[]> {
  if (chats.length === 0) return [];

  const myUserId = await resolveMyUserId(client);
  const preserveListIndexOrder = options?.preserveListIndexOrder === true;
  const telegramUsername = options?.telegramUsername?.trim() || "";

  let previewPayloads = await mapWithConcurrency(chats, PREVIEW_SYNC_CONCURRENCY, (chat) =>
    resolveLastMessagePreviewPayload(client, chat),
  );
  let avatarUrls = await mapWithConcurrency(chats, AVATAR_SYNC_CONCURRENCY, (chat) =>
    resolveChatAvatarUrl(client, chat),
  );
  let presences = await mapWithConcurrency(chats, PRESENCE_SYNC_CONCURRENCY, (chat) =>
    resolvePeerProfile(client, chat),
  );
  let memberCounts = options?.skipMemberCounts
    ? chats.map(() => null as number | null)
    : await mapWithConcurrency(chats, MEMBER_COUNT_SYNC_CONCURRENCY, (chat) =>
        memberCountFromChat(client, chat),
      );

  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < chats.length; i++) {
      if (previewPayloads[i]?.subtitle && avatarUrls[i]) continue;
      if (!previewPayloads[i]?.subtitle) {
        previewPayloads[i] = await resolveLastMessagePreviewPayload(client, chats[i]);
      }
      if (!avatarUrls[i]) {
        avatarUrls[i] = await resolveChatAvatarUrl(client, chats[i]);
      }
    }
  }

  const liveRows: Omit<LiveChatRow, "revision">[] = [];
  for (let i = 0; i < chats.length; i++) {
    const chat = chats[i];
    if (shouldOmitEmptyDialog(chat, { selfUserId: myUserId })) continue;
    const profile = presences[i];
    const preview = previewPayloads[i];
    const subtitleSegments = preview?.subtitleSegments ?? null;
    const peerUserId = peerUserIdFromChat(chat);
    liveRows.push({
      telegram_chat_id: chat.id,
      title: chatTitle(chat),
      subtitle: preview?.subtitle ?? "",
      ...(subtitleSegments ? { subtitle_segments: subtitleSegments } : {}),
      avatar_url: avatarUrls[i] ?? null,
      profile_photo: (() => {
        const markup = profilePhotoMarkupFromTdChatPhoto(chat.photo);
        if (!profile?.hasAnimation) return markup;
        return markup
          ? { ...markup, has_animation: true }
          : {
              custom_emoji_id: null,
              fill: null,
              has_animation: true,
              added_at: null,
              photo_id: null,
            };
      })(),
      last_message_at: lastMessageAtIso(chat),
      unread_count: normalizeUnreadCount(chat),
      peer_user_id: peerUserId,
      peer_username: profile?.username ?? peerUsernameFromChat(chat),
      chat_username: chatUsernameFromChat(chat),
      chat_kind: chatKindFromTdChat(chat),
      member_count: memberCounts[i] ?? null,
      peer_emoji_status_custom_emoji_id: resolveChatEmojiStatusCustomId(
        chat,
        profile?.emojiStatusCustomEmojiId ?? null,
      ),
      peer_accent_color_light: profile?.accentColorLight ?? null,
      peer_accent_color_dark: profile?.accentColorDark ?? null,
      peer_is_bot: profile?.isBot ?? false,
      peer_has_main_web_app: profile?.hasMainWebApp ?? false,
      presence_kind: profile?.presence?.kind ?? null,
      presence_at: profile?.presence?.at ?? null,
      chat_action: null,
      chat_action_user_id: null,
      chat_action_user_name: null,
      chat_action_expires_at: null,
      last_read_outbox_message_id: lastReadOutboxMessageIdFromChat(chat),
      last_read_inbox_message_id: lastReadInboxMessageIdFromChat(chat),
      ...lastMessageListRowMetaFromChat(chat, myUserId),
      ...(() => {
        const inArchive = options?.forceInArchive === true || isArchiveOnlyChat(chat);
        return {
          in_archive: inArchive,
          is_pinned: inArchive ? isChatPinnedInArchiveList(chat) : isChatPinnedInMainList(chat),
          pin_order: resolvePinOrder({
            chatOrder: inArchive ? archiveListOrderKey(chat) : mainListOrderKey(chat),
            listIndex: preserveListIndexOrder ? i : null,
          }),
          chat_folder_ids: telegramUsername
            ? mergeChatFolderIds(telegramUsername, chat.id, chatFolderIdsFromTdChat(chat))
            : chatFolderIdsFromTdChat(chat),
        };
      })(),
      // Bound id only from metadata; live paint via verify pass below.
      ...voiceChatFromTdChat(chat),
      list_tier: chatListTier(chat, { selfUserId: myUserId }),
      is_saved_messages: isSavedMessagesPeer(peerUserId, myUserId),
    });
  }

  // Verify bound group calls before painting list rings. Metadata alone must not
  // set has_active_voice_chat (stale empty leftovers keep a group_call_id).
  return mapWithConcurrency(liveRows, PREVIEW_SYNC_CONCURRENCY, async (row) => {
    const callId = row.voice_chat_group_call_id;
    if (typeof callId !== "number" || !Number.isFinite(callId) || callId <= 0) {
      return row;
    }
    const state = await verifyGroupCallLiveState(client, callId, {
      chatId: row.telegram_chat_id,
    });
    if (!state.live) {
      return {
        ...row,
        has_active_voice_chat: false,
        voice_chat_is_joined: false,
      };
    }
    return {
      ...row,
      has_active_voice_chat: true,
      // Green joined ring is client-session / self-on-roster — not list sync.
      voice_chat_is_joined: false,
    };
  });
}

/** Load remaining positioned main-list chats in small TDLib pages (non-blocking). */
export async function syncRemainingChatsInBackground(
  client: Client,
  telegramUsername: string,
): Promise<number> {
  await sleep(BACKGROUND_CHAT_SYNC_START_DELAY_MS);

  const cachedIds = new Set(
    (getLiveChatList(telegramUsername) ?? []).map((row) => row.telegram_chat_id),
  );

  logGateway("sync_chat_background_start", {
    telegramUsername,
    cachedCount: cachedIds.size,
    pageSize: BACKGROUND_CHAT_SYNC_PAGE_SIZE,
  });

  let merged = 0;

  const syncChatList = async (chatList: TdChatListRef): Promise<void> => {
    const chats = await loadChatsFromList(client, chatList, { telegramUsername });
    const pageChats = chats.filter((chat) => !cachedIds.has(chat.id));
    for (const chat of pageChats) cachedIds.add(chat.id);

    logGateway("sync_chat_background_list_snapshot", {
      telegramUsername,
      chatList,
      totalHydrated: chats.length,
      newChats: pageChats.length,
    });

    for (let offset = 0; offset < pageChats.length; offset += BACKGROUND_CHAT_SYNC_PAGE_SIZE) {
      // Scroll-up archive reveal takes the TDLib client — pause main/folder paging.
      while (isArchiveChatSyncInProgress(telegramUsername)) {
        await sleep(40);
      }
      const slice = pageChats.slice(offset, offset + BACKGROUND_CHAT_SYNC_PAGE_SIZE);
      if (slice.length === 0) continue;
      const visible = await omitHiddenPrivateChats(client, slice);
      if (visible.length === 0) continue;
      const rows = await buildLiveRowsForChats(client, visible, { telegramUsername });
      if (!messengerClientStillOwnsCache(telegramUsername, client)) return;
      mergeLiveChatRows(telegramUsername, rows);
      merged += rows.length;
      if (offset + BACKGROUND_CHAT_SYNC_PAGE_SIZE < pageChats.length) {
        await sleep(BACKGROUND_CHAT_SYNC_PAGE_DELAY_MS);
      }
    }
  };

  await syncChatList({ _: "chatListMain" });
  // Archive is deferred until the client scrolls up and requests it explicitly.
  const folderIds = await resolveChatFolderIdsForSync(client, telegramUsername);
  for (const folderId of folderIds) {
    await syncChatList({ _: "chatListFolder", chat_folder_id: folderId });
  }

  setPositionedComplete(telegramUsername, true);
  // Do not re-arm tier-3 after it already exhausted — that caused an endless
  // client load-more storm (Vercel: POST /chats-load-more every ~2s at count=375).
  if (!getTier3ListCursor(telegramUsername).exhausted) {
    setTier3Available(telegramUsername, true);
  }
  await touchMtprotoSync(telegramUsername);
  logGateway("sync_chat_background_done", {
    telegramUsername,
    mergedCount: merged,
    totalCached: getLiveChatList(telegramUsername)?.length ?? 0,
    tier3Available: isTier3Available(telegramUsername),
  });
  return merged;
}

/** On-demand batch of supplementary / unpositioned chats (tier 3 tail). */
export async function syncUnpositionedChatBatch(
  client: Client,
  telegramUsername: string,
  options?: { limit?: number },
): Promise<number> {
  const limit = options?.limit ?? TIER3_CHAT_SYNC_BATCH_SIZE;
  const cachedIds = new Set(
    (getLiveChatList(telegramUsername) ?? []).map((row) => row.telegram_chat_id),
  );

  const candidates: TdChat[] = [];
  const seen = new Set<number>();

  const tryAddChat = (chat: TdChat) => {
    if (seen.has(chat.id) || cachedIds.has(chat.id)) return;
    const tier = chatListTier(chat, { allowSupplementaryPrivate: true });
    if (tier !== "unpositioned") return;
    candidates.push(chat);
    seen.add(chat.id);
  };

  for (const chat of await loadForcedPrivateChats(client)) {
    if (candidates.length >= limit) break;
    const hydrated = await hydrateChatPositions(client, chat.id);
    if (hydrated) tryAddChat(hydrated);
  }

  for (const chat of await discoverPrivateChatsByContactSearch(
    client,
    SUPPLEMENTARY_CONTACT_SEARCH_QUERIES,
  )) {
    if (candidates.length >= limit) break;
    const hydrated = await hydrateChatPositions(client, chat.id);
    if (hydrated) tryAddChat(hydrated);
  }

  const cursor = getTier3ListCursor(telegramUsername);
  if (candidates.length < limit && !cursor.exhausted) {
    // Snapshot the full main list (TDLib 1.7+ getChats has no offsets), then pick unpositioned.
    const mainChats = await loadChatsFromList(client, { _: "chatListMain" });
    for (const chat of mainChats) {
      if (candidates.length >= limit) break;
      tryAddChat(chat);
    }
    cursor.exhausted = true;
  }

  const batch = await omitHiddenPrivateChats(client, candidates.slice(0, limit));
  if (batch.length === 0) {
    if (cursor.exhausted) {
      setTier3Available(telegramUsername, false);
    }
    return 0;
  }

  const rows = await buildLiveRowsForChats(client, batch, { telegramUsername });
  if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
  const tieredRows = rows.map((row) => ({ ...row, list_tier: "unpositioned" as ChatListTier }));
  mergeLiveChatRows(telegramUsername, tieredRows);
  await touchMtprotoSync(telegramUsername);

  logGateway("sync_chat_tier3_batch_done", {
    telegramUsername,
    mergedCount: tieredRows.length,
    totalCached: getLiveChatList(telegramUsername)?.length ?? 0,
    listExhausted: cursor.exhausted,
  });
  return tieredRows.length;
}

export {
  isBackgroundChatSyncInProgress,
  isTier3ChatSyncInProgress,
} from "./chatListSyncState.js";

export function scheduleBackgroundChatSync(client: Client, telegramUsername: string): void {
  if (!markBackgroundChatSyncStart(telegramUsername)) return;
  // Only flip incomplete while the first pass is unfinished. Re-running after
  // complete must not briefly report positionedComplete=false (client storm).
  if (!isPositionedComplete(telegramUsername)) {
    setPositionedComplete(telegramUsername, false);
  }
  void (async () => {
    try {
      await syncRemainingChatsInBackground(client, telegramUsername);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logGateway("sync_chat_background_error", { telegramUsername, message });
    } finally {
      markBackgroundChatSyncEnd(telegramUsername);
    }
  })();
}

export function scheduleTier3ChatSync(client: Client, telegramUsername: string): void {
  if (!markTier3ChatSyncStart(telegramUsername)) return;
  void (async () => {
    try {
      await syncUnpositionedChatBatch(client, telegramUsername);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logGateway("sync_chat_tier3_error", { telegramUsername, message });
    } finally {
      markTier3ChatSyncEnd(telegramUsername);
    }
  })();
}

export async function syncChatsFromTdlib(
  client: Client,
  telegramUsername: string,
): Promise<number> {
  await persistMtprotoConnection(client, telegramUsername);
  const count = await syncChatThreads(client, telegramUsername, {
    maxMainChats: null,
    includeArchive: false,
    includeSupplementarySearch: false,
    skipMemberCounts: true,
    replaceCache: true,
  });
  return count;
}

/**
 * Scroll-up reveal: load chatListArchive into the live cache and mark archive ready.
 * Idempotent while already ready / in flight.
 */
export async function syncArchiveChatList(
  client: Client,
  telegramUsername: string,
): Promise<number> {
  if (isArchiveListReady(telegramUsername)) return 0;
  if (!markArchiveChatSyncStart(telegramUsername)) return 0;
  try {
    logGateway("sync_chat_archive_start", {
      telegramUsername,
      backgroundInProgress: isBackgroundChatSyncInProgress(telegramUsername),
    });
    const archiveChats = await loadChatsFromList(client, { _: "chatListArchive" });
    const visible = await omitHiddenPrivateChats(client, archiveChats);
    const rows = await buildLiveRowsForChats(client, visible, {
      skipMemberCounts: true,
      forceInArchive: true,
      telegramUsername,
    });
    if (!messengerClientStillOwnsCache(telegramUsername, client)) return 0;
    if (rows.length > 0) {
      mergeLiveChatRows(telegramUsername, rows);
    } else {
      // Empty archive still needs a revision bump so clients refetch chatListSync.
      bumpLiveChatRevision(telegramUsername);
    }
    setArchiveListReady(telegramUsername, true);
    logGateway("sync_chat_archive_done", {
      telegramUsername,
      archiveCount: rows.length,
    });
    return rows.length;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logGateway("sync_chat_archive_error", { telegramUsername, message });
    throw err;
  } finally {
    markArchiveChatSyncEnd(telegramUsername);
  }
}

/** Fire-and-forget archive sync for scroll-up reveal. Returns whether a run was started. */
export function scheduleArchiveChatSync(client: Client, telegramUsername: string): boolean {
  if (isArchiveListReady(telegramUsername)) return false;
  if (isArchiveChatSyncInProgress(telegramUsername)) return false;
  void syncArchiveChatList(client, telegramUsername).catch(() => {
    /* logged inside syncArchiveChatList */
  });
  return true;
}
