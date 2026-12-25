import fs from "fs";
import os from "os";
import path from "path";
import type { Client } from "tdl";
import {
  applyReadOutboxToHistoryMessages,
  applyCumulativeOutgoingReadStatuses,
  chatKindFromTdChat,
  effectiveReadOutboxMessageId,
  enrichOutgoingReadStatuses,
  mapHistoryMessage,
  type ChatKind,
  type MappedChatHistoryMessage,
} from "./messageHistoryMap.js";
import { lastReadInboxMessageIdFromChat, lastReadOutboxMessageIdFromChat, memberCountFromChat, normalizeUnreadCount, type TdChat, type TdMessage } from "./chatPreview.js";
import { logGateway } from "./gatewayLog.js";
import type { TdUserProfileCache } from "./tdUserProfile.js";

export type { ChatKind, MappedChatHistoryMessage };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * TDLib `sendMessage` returns a temporary id while `sending_state` is pending.
 * Wait for `updateMessageSendSucceeded` so the API/cache only ever see the
 * permanent id — otherwise history polls paint a second bubble for the final id.
 */
function waitForOutgoingMessageSendResult(
  client: Client,
  chatId: number,
  tempMessageId: number,
  timeoutMs = 20_000,
): Promise<TdMessage | null> {
  if (!(Number.isFinite(tempMessageId) && tempMessageId > 0)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (message: TdMessage | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.removeListener("update", onUpdate);
      } catch {
        /* ignore */
      }
      resolve(message);
    };
    const onUpdate = (update: Record<string, unknown>) => {
      const type = update._;
      if (type === "updateMessageSendSucceeded") {
        const oldId = Number(update.old_message_id);
        const message = update.message as TdMessage | undefined;
        const messageChatId = Number(message?.chat_id);
        if (
          oldId === tempMessageId &&
          message &&
          (!Number.isFinite(messageChatId) || messageChatId === chatId)
        ) {
          finish(message);
        }
        return;
      }
      if (type === "updateMessageSendFailed") {
        const oldId = Number(update.old_message_id);
        if (oldId === tempMessageId) finish(null);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    client.on("update", onUpdate);
  });
}

async function mapOutgoingSendResult(
  client: Client,
  chatId: number,
  sent: TdMessage,
): Promise<MappedChatHistoryMessage | null> {
  const tempId = Number(sent.id);
  let resolved = sent;
  let sendCompleted = !sent.sending_state;
  if (sent.sending_state?._ === "messageSendingStatePending") {
    const finalMessage = await waitForOutgoingMessageSendResult(client, chatId, tempId);
    if (finalMessage) {
      resolved = finalMessage;
      sendCompleted = true;
    }
  }
  const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  const myUserId = await resolveMyUserId(client);
  const mapped = await mapHistoryMessage(client, resolved, chat, new Map(), new Map(), myUserId);
  if (!mapped || !mapped.is_outgoing) return mapped;
  if (sendCompleted && mapped.outgoing_status === "pending") {
    return { ...mapped, outgoing_status: "delivered" };
  }
  return mapped;
}

function sortHistoryMessages(rows: MappedChatHistoryMessage[]): MappedChatHistoryMessage[] {
  return [...rows].sort((a, b) => {
    const byTime = Date.parse(a.sent_at) - Date.parse(b.sent_at);
    if (byTime !== 0) return byTime;
    return a.telegram_message_id - b.telegram_message_id;
  });
}

function oldestRawMessageId(messages: TdMessage[]): number | null {
  let oldest: number | null = null;
  for (const message of messages) {
    const telegramMessageId = Number(message.id);
    if (!Number.isFinite(telegramMessageId) || telegramMessageId <= 0) continue;
    if (oldest == null || telegramMessageId < oldest) oldest = telegramMessageId;
  }
  return oldest;
}

export async function resolveMyUserId(client: Client): Promise<number | null> {
  try {
    const me = (await client.invoke({ _: "getMe" })) as { id?: number };
    return typeof me.id === "number" ? me.id : null;
  } catch {
    return null;
  }
}

/** TDLib slim/no chat DB: restored DMs and not-yet-hydrated list rows 404 on getChat. */
export function isTdChatMissingError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /chat not found/i.test(message);
}

/**
 * Open a chat for history. If TDLib has not hydrated it yet (lazy chat list),
 * create the private/basic/supergroup chat from the id so getChat succeeds.
 */
export async function ensureTdChatLoaded(client: Client, chatId: number): Promise<TdChat> {
  const id = Math.trunc(chatId);
  const tryGet = async (): Promise<TdChat | null> => {
    try {
      try {
        await client.invoke({ _: "openChat", chat_id: id });
      } catch {
        /* Chat not found until created */
      }
      return (await client.invoke({ _: "getChat", chat_id: id })) as TdChat;
    } catch {
      return null;
    }
  };

  const first = await tryGet();
  if (first) return first;

  logGateway("chat_ensure_create", { chatId: id });
  if (id > 0) {
    try {
      try {
        await client.invoke({ _: "getUser", user_id: id });
      } catch {
        /* createPrivateChat may still fetch the user */
      }
      await client.invoke({
        _: "createPrivateChat",
        user_id: id,
        force: true,
      });
    } catch (err) {
      logGateway("chat_ensure_private_failed", {
        chatId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (id < -1_000_000_000_000) {
    const supergroupId = -id - 1_000_000_000_000;
    try {
      await client.invoke({
        _: "createSupergroupChat",
        supergroup_id: supergroupId,
        force: true,
      });
    } catch (err) {
      logGateway("chat_ensure_supergroup_failed", {
        chatId: id,
        supergroupId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (id < 0) {
    const groupId = -id;
    try {
      await client.invoke({
        _: "createBasicGroupChat",
        basic_group_id: groupId,
        force: true,
      });
    } catch {
      try {
        await client.invoke({
          _: "createSupergroupChat",
          supergroup_id: groupId,
          force: true,
        });
      } catch (err) {
        logGateway("chat_ensure_group_failed", {
          chatId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const second = await tryGet();
  if (second) return second;
  throw new Error("Chat not found");
}

async function mapHistoryBatch(
  client: Client,
  messages: TdMessage[],
  chat: TdChat,
): Promise<MappedChatHistoryMessage[]> {
  const userCache = new Map<number, TdUserProfileCache>();
  const chatCache = new Map<number, { title: string; isChannel: boolean }>();
  const myUserId = await resolveMyUserId(client);
  const mapped = await Promise.all(
    messages.map((message) =>
      mapHistoryMessage(client, message, chat, userCache, chatCache, myUserId),
    ),
  );
  const rows: MappedChatHistoryMessage[] = [];
  const seenIds = new Set<number>();
  for (const row of mapped) {
    if (!row) continue;
    if (seenIds.has(row.telegram_message_id)) continue;
    seenIds.add(row.telegram_message_id);
    rows.push(row);
  }
  return sortHistoryMessages(rows);
}

export async function fetchChatHistory(
  client: Client,
  chatId: number,
  limit = 50,
  beforeMessageId?: number | null,
): Promise<{
  chat_kind: ChatKind;
  self_user_id: number | null;
  messages: MappedChatHistoryMessage[];
  has_more_older: boolean;
  next_before_message_id: number | null;
  last_read_outbox_message_id: number | null;
}> {
  const chat = await ensureTdChatLoaded(client, chatId);

  const pageLimit = Math.min(Math.max(limit, 1), 100);
  const loadOlder =
    typeof beforeMessageId === "number" &&
    Number.isFinite(beforeMessageId) &&
    beforeMessageId > 0;
  const rawBatchLimit = Math.min(100, Math.max(pageLimit, 50));
  const chatKind = chatKindFromTdChat(chat);
  const selfUserId = await resolveMyUserId(client);

  const loadPage = async (cursorMessageId?: number | null): Promise<TdMessage[]> => {
    const fromMessageId =
      typeof cursorMessageId === "number" &&
      Number.isFinite(cursorMessageId) &&
      cursorMessageId > 0
        ? cursorMessageId
        : 0;
    const requestLimit =
      fromMessageId > 0 ? Math.min(100, pageLimit + 1) : rawBatchLimit;
    // TDLib: offset 0 starts at from_message_id; negative offset adds *newer* messages.
    const history = (await client.invoke({
      _: "getChatHistory",
      chat_id: chatId,
      from_message_id: fromMessageId,
      offset: 0,
      limit: requestLimit,
      only_local: false,
    })) as { messages?: TdMessage[] };
    const raw = Array.isArray(history.messages) ? history.messages : [];
    return raw.filter((message) => {
      const telegramMessageId = Number(message.id);
      if (fromMessageId <= 0) return true;
      return Number.isFinite(telegramMessageId) && telegramMessageId < fromMessageId;
    });
  };

  const mappedById = new Map<number, MappedChatHistoryMessage>();
  let cursorMessageId: number | null = loadOlder ? beforeMessageId! : null;
  let lastBatchWasFull = false;
  let lastRawOldestId: number | null = null;
  let hitEof = false;
  let batches = 0;
  let totalRaw = 0;
  let totalMapped = 0;
  const maxBatches = 20;
  const batchFullThreshold = loadOlder ? pageLimit : rawBatchLimit;

  // Keep paging until we fill pageLimit or TDLib returns an empty page.
  // Short first pages are common after openChat and must NOT be treated as EOF
  // (that left chats like channels stuck at 2–4 visible messages).
  while (batches < maxBatches && mappedById.size < pageLimit) {
    let raw = await loadPage(cursorMessageId);
    // tdesktop/TDLib: first older page can briefly return empty while the
    // server slice is still warming after openChat — retry with backoff
    // before treating the edge as EOF.
    if (loadOlder && batches === 0 && raw.length === 0) {
      for (const delayMs of [500, 1000, 1500]) {
        await sleep(delayMs);
        raw = await loadPage(cursorMessageId);
        if (raw.length > 0) {
          break;
        }
      }
    }
    if (!loadOlder && batches === 0 && raw.length < Math.min(rawBatchLimit, 5)) {
      await sleep(600);
      raw = await loadPage(null);
    }
    if (raw.length === 0) {
      lastBatchWasFull = false;
      hitEof = true;
      break;
    }

    lastBatchWasFull = raw.length >= batchFullThreshold;
    lastRawOldestId = oldestRawMessageId(raw) ?? lastRawOldestId;
    const freshChat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
    const sizeBefore = mappedById.size;
    const mapped = await mapHistoryBatch(client, raw, freshChat);
    totalRaw += raw.length;
    totalMapped += mapped.length;
    for (const row of mapped) {
      mappedById.set(row.telegram_message_id, row);
    }

    const oldestRawId = oldestRawMessageId(raw);
    if (oldestRawId == null) {
      lastBatchWasFull = false;
      hitEof = true;
      break;
    }

    if (mapped.length < raw.length) {
      logGateway("chat_history_map_drop", {
        chatId,
        loadOlder,
        batch: batches,
        rawCount: raw.length,
        mappedCount: mapped.length,
        dropped: raw.length - mapped.length,
        mappedTotal: mappedById.size,
        pageLimit,
      });
    }

    // Filled the requested page — probe one older row before claiming more.
    if (mappedById.size >= pageLimit) {
      const probeFrom = lastRawOldestId;
      if (probeFrom != null && probeFrom > 0) {
        let probe = await loadPage(probeFrom);
        if (probe.length === 0) {
          for (const delayMs of [500, 1000]) {
            await sleep(delayMs);
            probe = await loadPage(probeFrom);
            if (probe.length > 0) break;
          }
        }
        if (probe.length === 0) hitEof = true;
      }
      break;
    }

    // No new mapped rows and cursor cannot advance — treat as EOF.
    if (mappedById.size === sizeBefore && oldestRawId === cursorMessageId) {
      hitEof = true;
      break;
    }

    // Short batch is not EOF: walk older from the oldest raw id.
    cursorMessageId = oldestRawId;
    batches += 1;
  }

  const sorted = sortHistoryMessages([...mappedById.values()]);
  const finalChat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  const pageSlice = sorted.slice(-pageLimit);
  let messages = applyReadOutboxToHistoryMessages(pageSlice, finalChat);
  if (chatKind === "private") {
    messages = await enrichOutgoingReadStatuses(client, finalChat, messages);
    messages = applyReadOutboxToHistoryMessages(messages, finalChat);
    messages = applyCumulativeOutgoingReadStatuses(messages);
  }
  const oldestReturnedId = messages[0]?.telegram_message_id ?? null;
  // Empty page closes the edge. Otherwise keep pagination open when we returned
  // rows, hit the page budget, or only raw rows survived (all mapped null).
  const hasMoreOlder =
    !hitEof &&
    (messages.length > 0 ||
      mappedById.size >= pageLimit ||
      lastBatchWasFull ||
      (lastRawOldestId != null && totalRaw > totalMapped && totalRaw > 0));
  const nextBeforeMessageId = hasMoreOlder
    ? oldestReturnedId ?? lastRawOldestId
    : null;

  logGateway("chat_history_page", {
    chatId,
    loadOlder,
    beforeMessageId: beforeMessageId ?? null,
    pageLimit,
    batches,
    totalRaw,
    totalMapped,
    returned: messages.length,
    hasMoreOlder,
    hitEof,
    lastBatchWasFull,
    nextBeforeMessageId,
  });

  const lastReadOutbox = effectiveReadOutboxMessageId(
    lastReadOutboxMessageIdFromChat(finalChat),
    ...messages
      .filter((row) => row.is_outgoing && row.outgoing_status === "read")
      .map((row) => row.telegram_message_id),
  );

  const memberCount = await memberCountFromChat(client, finalChat);

  return {
    chat_kind: chatKind,
    self_user_id: selfUserId,
    member_count: memberCount,
    messages,
    has_more_older: hasMoreOlder,
    next_before_message_id: nextBeforeMessageId,
    last_read_outbox_message_id: lastReadOutbox,
    last_read_inbox_message_id: lastReadInboxMessageIdFromChat(finalChat),
  };
}

/** Load a symmetric window around a message id (older above + newer below). */
export async function fetchChatHistoryAroundMessage(
  client: Client,
  chatId: number,
  anchorMessageId: number,
  limit = 50,
  olderAbove?: number,
  newerBelow?: number,
): Promise<{
  chat_kind: ChatKind;
  self_user_id: number | null;
  messages: MappedChatHistoryMessage[];
  has_more_older: boolean;
  next_before_message_id: number | null;
  last_read_outbox_message_id: number | null;
  last_read_inbox_message_id: number | null;
  member_count: number | null;
}> {
  const anchorId = Math.trunc(anchorMessageId);
  if (!Number.isFinite(anchorId) || anchorId <= 0) {
    const fallback = await fetchChatHistory(client, chatId, limit);
    const loaded = await ensureTdChatLoaded(client, chatId);
    return { ...fallback, member_count: await memberCountFromChat(client, loaded) };
  }

  const pageLimit = Math.min(Math.max(limit, 1), 100);
  const chat = await ensureTdChatLoaded(client, chatId);
  const chatKind = chatKindFromTdChat(chat);
  const selfUserId = await resolveMyUserId(client);

  const contextBefore = Math.min(
    Math.max(0, olderAbove ?? Math.max(2, Math.floor(pageLimit * 0.2))),
    pageLimit - 1,
  );
  const defaultNewer = Math.max(1, pageLimit - contextBefore);
  const newerWanted = Math.min(
    Math.max(1, newerBelow ?? defaultNewer),
    pageLimit - contextBefore,
  );

  const rawById = new Map<number, TdMessage>();
  const collectRaw = (messages: TdMessage[]) => {
    for (const message of messages) {
      const telegramMessageId = Number(message.id);
      if (!Number.isFinite(telegramMessageId) || telegramMessageId <= 0) continue;
      rawById.set(telegramMessageId, message);
    }
  };

  if (newerWanted > 0) {
    const newerHistory = (await client.invoke({
      _: "getChatHistory",
      chat_id: chatId,
      from_message_id: anchorId,
      offset: -Math.max(newerWanted, 1),
      limit: Math.min(100, newerWanted + 1),
      only_local: false,
    })) as { messages?: TdMessage[] };
    collectRaw(
      (Array.isArray(newerHistory.messages) ? newerHistory.messages : []).filter((message) => {
        const telegramMessageId = Number(message.id);
        return Number.isFinite(telegramMessageId) && telegramMessageId >= anchorId;
      }),
    );
  }

  const loadOlderAround = async (): Promise<TdMessage[]> => {
    // TDLib requires offset <= 0; offset 0 returns from_message_id and older messages.
    // Request one extra older row so a filled `older_above` budget is not treated as EOF.
    const olderHistory = (await client.invoke({
      _: "getChatHistory",
      chat_id: chatId,
      from_message_id: anchorId,
      offset: 0,
      limit: Math.min(100, contextBefore + 2),
      only_local: false,
    })) as { messages?: TdMessage[] };
    return (Array.isArray(olderHistory.messages) ? olderHistory.messages : []).filter((message) => {
      const telegramMessageId = Number(message.id);
      return Number.isFinite(telegramMessageId) && telegramMessageId < anchorId;
    });
  };

  let olderRaw = await loadOlderAround();
  if (olderRaw.length === 0) {
    for (const delayMs of [500, 1000, 1500]) {
      await sleep(delayMs);
      olderRaw = await loadOlderAround();
      if (olderRaw.length > 0) break;
    }
  }
  collectRaw(olderRaw);

  let messages: MappedChatHistoryMessage[] = [];
  if (rawById.size > 0) {
    const freshChat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
    let mapped = await mapHistoryBatch(client, [...rawById.values()], freshChat);
    mapped = applyReadOutboxToHistoryMessages(mapped, freshChat);
    if (chatKind === "private") {
      mapped = await enrichOutgoingReadStatuses(client, freshChat, mapped);
      mapped = applyReadOutboxToHistoryMessages(mapped, freshChat);
      mapped = applyCumulativeOutgoingReadStatuses(mapped);
    }
    const sorted = sortHistoryMessages(mapped);
    if (sorted.length <= pageLimit) {
      messages = sorted;
    } else {
      // Keep a window centered on the anchor — never drop older context by
      // taking only the oldest pageLimit rows (that hides the unread band).
      const anchorIndex = sorted.findIndex(
        (row) => row.telegram_message_id === anchorId,
      );
      if (anchorIndex < 0) {
        messages = sorted.slice(0, pageLimit);
      } else {
        const olderWanted = Math.min(
          contextBefore,
          Math.max(0, pageLimit - 1),
        );
        let startIndex = Math.max(0, anchorIndex - olderWanted);
        let endIndex = Math.min(sorted.length - 1, startIndex + pageLimit - 1);
        if (endIndex - startIndex + 1 < pageLimit) {
          startIndex = Math.max(0, endIndex - pageLimit + 1);
        }
        messages = sorted.slice(startIndex, endIndex + 1);
      }
    }
  }

  const finalChat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  const oldestReturnedId = messages[0]?.telegram_message_id ?? null;
  let oldestCollectedId: number | null = null;
  let olderRawCount = 0;
  for (const id of rawById.keys()) {
    if (oldestCollectedId == null || id < oldestCollectedId) oldestCollectedId = id;
    if (id < anchorId) olderRawCount += 1;
  }
  // Around windows only cover `older_above` / `newer_below`. Filling that
  // budget is not the start of the chat — a probe row (or a window that
  // dropped older collected ids) means scroll-up still has history. A short
  // older slice is the start of the chat, so the top load line must stay off.
  const windowDroppedOlder =
    oldestReturnedId != null &&
    oldestCollectedId != null &&
    oldestCollectedId < oldestReturnedId;
  let hasMoreOlder = windowDroppedOlder || olderRawCount > contextBefore;
  if (!hasMoreOlder && contextBefore > 0 && olderRawCount >= contextBefore) {
    const oldestOlderId = oldestRawMessageId(olderRaw);
    if (oldestOlderId != null && oldestOlderId > 0) {
      const probeOlder = async (): Promise<TdMessage[]> => {
        const probeHistory = (await client.invoke({
          _: "getChatHistory",
          chat_id: chatId,
          from_message_id: oldestOlderId,
          offset: 0,
          limit: 2,
          only_local: false,
        })) as { messages?: TdMessage[] };
        return (Array.isArray(probeHistory.messages) ? probeHistory.messages : []).filter(
          (message) => {
            const telegramMessageId = Number(message.id);
            return Number.isFinite(telegramMessageId) && telegramMessageId < oldestOlderId;
          },
        );
      };
      let probe = await probeOlder();
      if (probe.length === 0) {
        for (const delayMs of [500, 1000]) {
          await sleep(delayMs);
          probe = await probeOlder();
          if (probe.length > 0) break;
        }
      }
      hasMoreOlder = probe.length > 0;
    }
  }
  const nextBeforeMessageId =
    hasMoreOlder && oldestReturnedId != null ? oldestReturnedId : null;

  const lastReadOutbox = effectiveReadOutboxMessageId(
    lastReadOutboxMessageIdFromChat(finalChat),
    ...messages
      .filter((row) => row.is_outgoing && row.outgoing_status === "read")
      .map((row) => row.telegram_message_id),
  );

  const memberCount = await memberCountFromChat(client, finalChat);

  return {
    chat_kind: chatKind,
    self_user_id: selfUserId,
    member_count: memberCount,
    messages,
    has_more_older: hasMoreOlder,
    next_before_message_id: nextBeforeMessageId,
    last_read_outbox_message_id: lastReadOutbox,
    last_read_inbox_message_id: lastReadInboxMessageIdFromChat(finalChat),
  };
}

/** Load a window around the inbox read cursor (first-unread area), not the latest tail. */
export async function fetchChatHistoryAroundUnread(
  client: Client,
  chatId: number,
  limit = 50,
  lastReadInboxHint?: number | null,
): Promise<{
  chat_kind: ChatKind;
  self_user_id: number | null;
  messages: MappedChatHistoryMessage[];
  has_more_older: boolean;
  next_before_message_id: number | null;
  last_read_outbox_message_id: number | null;
  last_read_inbox_message_id: number | null;
  member_count: number | null;
}> {
  const pageLimit = Math.min(Math.max(limit, 1), 100);
  const chat = await ensureTdChatLoaded(client, chatId);
  const unreadCount = normalizeUnreadCount(chat);
  const hintRaw = Number(lastReadInboxHint);
  const hint =
    Number.isFinite(hintRaw) && hintRaw > 0 ? Math.trunc(hintRaw) : null;
  const lastReadInbox =
    lastReadInboxMessageIdFromChat(chat) ?? hint;

  if (unreadCount <= 0) {
    const fallback = await fetchChatHistory(client, chatId, limit);
    return {
      ...fallback,
      last_read_inbox_message_id: lastReadInboxMessageIdFromChat(
        (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat,
      ),
      member_count: await memberCountFromChat(client, chat),
    };
  }

  if (lastReadInbox == null) {
    // Unreads exist but TDLib has no inbox cursor yet — still avoid a blind tail open.
    // Anchor near the newest messages with room above so the client can scroll to first unread in-window.
    const fallback = await fetchChatHistory(client, chatId, limit);
    return {
      ...fallback,
      last_read_inbox_message_id: null,
      member_count: await memberCountFromChat(client, chat),
    };
  }

  // telegram-tt Around: keep a solid band of older context above the read
  // cursor, then fill the rest with unread/newer rows (not a hard 20-cap).
  const minOlder = Math.min(30, Math.max(2, pageLimit - 1));
  const contextBefore = Math.min(
    Math.max(minOlder, Math.floor(pageLimit * 0.45)),
    pageLimit - 1,
  );
  const newerWanted = Math.min(
    pageLimit - contextBefore,
    Math.max(Math.floor(pageLimit * 0.4), unreadCount + 6),
  );
  const olderAbove = contextBefore;
  // Prefer enough room for older+newer; allow up to pageLimit (caller may pass 80–120).
  const aroundLimit = Math.min(pageLimit, contextBefore + newerWanted + 1);

  const around = await fetchChatHistoryAroundMessage(
    client,
    chatId,
    lastReadInbox,
    aroundLimit,
    olderAbove,
  );
  return {
    ...around,
    last_read_inbox_message_id:
      around.last_read_inbox_message_id ?? lastReadInbox,
  };
}

/** Messages newer than sinceMessageId — for live tail sync without re-fetching the whole page. */
export async function fetchChatHistorySince(
  client: Client,
  chatId: number,
  sinceMessageId: number,
  limit = 50,
): Promise<{
  chat_kind: ChatKind;
  self_user_id: number | null;
  member_count: number | null;
  messages: MappedChatHistoryMessage[];
  last_read_outbox_message_id: number | null;
}> {
  const sinceId = Math.trunc(sinceMessageId);
  if (!Number.isFinite(sinceId) || sinceId <= 0) {
    throw new Error("invalid_since_message_id");
  }

  const pageLimit = Math.min(Math.max(limit, 1), 100);
  const chat = await ensureTdChatLoaded(client, chatId);
  const chatKind = chatKindFromTdChat(chat);
  const selfUserId = await resolveMyUserId(client);

  const history = (await client.invoke({
    _: "getChatHistory",
    chat_id: chatId,
    from_message_id: sinceId,
    offset: -pageLimit,
    limit: pageLimit,
    only_local: false,
  })) as { messages?: TdMessage[] };
  const raw = (Array.isArray(history.messages) ? history.messages : []).filter((message) => {
    const telegramMessageId = Number(message.id);
    return Number.isFinite(telegramMessageId) && telegramMessageId > sinceId;
  });

  let messages: MappedChatHistoryMessage[] = [];
  if (raw.length > 0) {
    let mapped = await mapHistoryBatch(client, raw, chat);
    mapped = applyReadOutboxToHistoryMessages(mapped, chat);
    if (chatKind === "private") {
      mapped = await enrichOutgoingReadStatuses(client, chat, mapped);
      mapped = applyReadOutboxToHistoryMessages(mapped, chat);
      mapped = applyCumulativeOutgoingReadStatuses(mapped);
    }
    messages = sortHistoryMessages(mapped);
  }

  const lastReadOutbox = effectiveReadOutboxMessageId(
    lastReadOutboxMessageIdFromChat(chat),
    ...messages
      .filter((row) => row.is_outgoing && row.outgoing_status === "read")
      .map((row) => row.telegram_message_id),
  );
  const memberCount = await memberCountFromChat(client, chat);

  return {
    chat_kind: chatKind,
    self_user_id: selfUserId,
    member_count: memberCount,
    messages,
    last_read_outbox_message_id: lastReadOutbox,
    last_read_inbox_message_id: lastReadInboxMessageIdFromChat(chat),
  };
}

/** Mark inbox read up to messageId via TDLib viewMessages (authoritative unread_count). */
export async function viewChatInboxMessagesUpTo(
  client: Client,
  chatId: number,
  messageId: number,
): Promise<{ unread_count: number; last_read_inbox_message_id: number | null }> {
  const mid = Math.trunc(messageId);
  if (!Number.isFinite(mid) || mid <= 0) {
    return { unread_count: 0, last_read_inbox_message_id: null };
  }

  await ensureTdChatLoaded(client, chatId);

  await client.invoke({
    _: "viewMessages",
    chat_id: chatId,
    message_ids: [mid],
    source: { _: "messageSourceChatHistory" },
    force_read: true,
  });

  const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  return {
    unread_count: normalizeUnreadCount(chat),
    last_read_inbox_message_id: lastReadInboxMessageIdFromChat(chat),
  };
}

/** Mark inbox messages as read (clears unread badge like Telegram when a chat is opened). */
export async function markChatInboxRead(client: Client, chatId: number): Promise<void> {
  try {
    const chat = await ensureTdChatLoaded(client, chatId);
    const lastMessage = chat.last_message as { id?: number } | null | undefined;
    const lastId = Number(lastMessage?.id);
    if (Number.isFinite(lastId) && lastId > 0) {
      await client.invoke({
        _: "viewMessages",
        chat_id: chatId,
        message_ids: [Math.trunc(lastId)],
        force_read: true,
      });
    }
  } catch {
    /* best effort */
  }
}

const MAX_OUTGOING_TEXT_LENGTH = 4096;

export async function sendChatTextMessage(
  client: Client,
  chatId: number,
  text: string,
  replyToMessageId?: number | null,
): Promise<MappedChatHistoryMessage | null> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_OUTGOING_TEXT_LENGTH) return null;

  await ensureTdChatLoaded(client, chatId);

  const replyId = Number(replyToMessageId);
  const message = (await client.invoke({
    _: "sendMessage",
    chat_id: chatId,
    ...(Number.isFinite(replyId) && replyId > 0
      ? {
          reply_to: {
            _: "inputMessageReplyToMessage",
            message_id: Math.trunc(replyId),
          },
        }
      : {}),
    input_message_content: {
      _: "inputMessageText",
      text: {
        _: "formattedText",
        text: trimmed,
        entities: [],
      },
    },
  })) as TdMessage;

  return mapOutgoingSendResult(client, chatId, message);
}

const MAX_OUTGOING_PHOTO_BYTES = 8 * 1024 * 1024;

export async function sendChatPhotoMessage(
  client: Client,
  chatId: number,
  photoBytes: Buffer,
  options?: {
    caption?: string | null;
    mime?: string | null;
    replyToMessageId?: number | null;
  },
): Promise<MappedChatHistoryMessage | null> {
  if (!Buffer.isBuffer(photoBytes) || photoBytes.length === 0) return null;
  if (photoBytes.length > MAX_OUTGOING_PHOTO_BYTES) return null;

  const caption = typeof options?.caption === "string" ? options.caption.trim() : "";
  if (caption.length > MAX_OUTGOING_TEXT_LENGTH) return null;

  await ensureTdChatLoaded(client, chatId);

  const mime = (options?.mime || "image/jpeg").toLowerCase();
  const ext =
    mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : mime.includes("gif") ? "gif" : "jpg";
  const tempPath = path.join(
    os.tmpdir(),
    `hsp-chat-photo-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`,
  );
  await fs.promises.writeFile(tempPath, photoBytes);

  try {
    const replyId = Number(options?.replyToMessageId);
    const message = (await client.invoke({
      _: "sendMessage",
      chat_id: chatId,
      ...(Number.isFinite(replyId) && replyId > 0
        ? {
            reply_to: {
              _: "inputMessageReplyToMessage",
              message_id: Math.trunc(replyId),
            },
          }
        : {}),
      input_message_content: {
        _: "inputMessagePhoto",
        photo: {
          _: "inputFileLocal",
          path: tempPath,
        },
        thumbnail: null,
        added_sticker_file_ids: [],
        width: 0,
        height: 0,
        caption: {
          _: "formattedText",
          text: caption,
          entities: [],
        },
        show_caption_above_media: false,
        self_destruct_type: null,
        has_spoiler: false,
      },
    })) as TdMessage;

    return mapOutgoingSendResult(client, chatId, message);
  } finally {
    await fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

export async function editChatTextMessage(
  client: Client,
  chatId: number,
  messageId: number,
  text: string,
): Promise<MappedChatHistoryMessage | null> {
  const trimmed = text.trim();
  const telegramMessageId = Number(messageId);
  if (!trimmed || trimmed.length > MAX_OUTGOING_TEXT_LENGTH) return null;
  if (!Number.isFinite(telegramMessageId) || telegramMessageId <= 0) return null;

  const message = (await client.invoke({
    _: "editMessageText",
    chat_id: chatId,
    message_id: Math.trunc(telegramMessageId),
    input_message_content: {
      _: "inputMessageText",
      text: {
        _: "formattedText",
        text: trimmed,
        entities: [],
      },
    },
  })) as TdMessage;

  const chat = (await client.invoke({ _: "getChat", chat_id: chatId })) as TdChat;
  const myUserId = await resolveMyUserId(client);
  const mapped = await mapHistoryMessage(client, message, chat, new Map(), new Map(), myUserId);
  if (!mapped || !mapped.is_outgoing) return mapped;
  return mapped;
}

/** Delete messages in a chat (own messages for 1:1; revoke where Telegram allows). */
export async function deleteChatMessages(
  client: Client,
  chatId: number,
  messageIds: number[],
): Promise<{ ok: boolean; deleted_message_ids: number[] }> {
  const ids = [
    ...new Set(
      messageIds
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0)
        .map((id) => Math.trunc(id)),
    ),
  ];
  if (ids.length === 0) {
    return { ok: false, deleted_message_ids: [] };
  }

  await client.invoke({
    _: "deleteMessages",
    chat_id: chatId,
    message_ids: ids,
    revoke: true,
  });

  return { ok: true, deleted_message_ids: ids };
}
