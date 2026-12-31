import type { MessageChatRowData } from "./components/messages/MessageChatRow";
import {
  MESSAGE_CHAT_HISTORY_PAGE_SIZE,
  MESSAGE_CHAT_HISTORY_PREVIEW_SIZE,
} from "./components/messages/messageChatLayout";
import type { ChatHistoryPageResult } from "./telegram/fetchTelegramChatHistoryPage";
import {
  abandonForegroundHistoryFlightsExcept,
  abandonForegroundHistoryFlightsForChat,
  abortBackgroundHistoryFetches,
  loadTelegramChatHistoryFirstPage,
  setActiveOpenHistoryChatId,
} from "./telegram/fetchTelegramChatHistoryPage";
import {
  type CachedChatHistoryPage,
  type ChatHistoryCacheAnchorSpec,
  getCachedChatHistory,
  isChatHistoryCacheAnchorMatch,
  isChatHistoryCacheComplete,
  isChatHistoryCacheFresh,
  PREVIEW_FRESH_MS,
  pokeChatHistoryCacheListeners,
  setCachedChatHistory,
} from "./messageChatHistoryCache";
import {
  getOpenChatHistoryCacheAnchorSpec,
  resolveChatOpenSession,
  shouldPrefetchHistoryAroundUnread,
} from "./components/messages/chatOpenSession";
import { logPageDisplay } from "./pageDisplayLog";
import {
  isChatListSyncInProgress,
  subscribeChatListSyncStatus,
} from "./components/messages/chatListSyncStatus";
import {
  isVoiceDialogUiOpen,
  subscribeVoiceDialogUiOpen,
} from "./components/messages/voiceDialogUiGate";
import { readAuthenticatedHomeCompactChatLayoutSync } from "./authenticatedHomeLayoutWidth";
import { computeTelegramLayoutStartupSnapshot } from "./components/telegramWebApp";
import { isCompactChatRouteActive } from "./compactChatRouteGate";
import { abortIosCompetingReads } from "./telegram/iosCompetingRead";
import {
  CHAT_LIST_FIRST_SCREEN_HISTORY_WAIT_MS,
  isChatListFirstScreenReadyForCatalogWarm,
  waitForChatListFirstScreenReadyForCatalogWarm,
} from "./listCatalogWarm";

/** Defer preview warming while the list or an opening chat needs the gateway. */
function shouldPauseListBackgroundPrefetch(): boolean {
  if (openChatLoadingId != null) return true;
  if (isCompactChatRouteActive()) return true;
  if (readAuthenticatedHomeCompactChatLayoutSync()) return true;
  const snap = computeTelegramLayoutStartupSnapshot();
  const platform = snap.platformEffective?.trim().toLowerCase();
  if (platform === "ios" || platform === "android") return true;
  if (snap.isMobileWebUserAgent && snap.webAppPresent) return true;
  return false;
}

/** Max visible chats we warm in the background (viewport-driven). */
const PREFETCH_VISIBLE_MAX = 7;
/** Preview rows warmed immediately when the viewport changes (visual top first). */
const VISIBLE_PREVIEW_BATCH = 5;
const MAX_BACKGROUND_CONCURRENT = 2;
/** Stagger between background list prefetches (telegram-tt). */
const TOP_CHAT_PREFETCH_INTERVAL_MS = 100;
/**
 * Neighbor history stays paused for as long as a chat is selected. A 12s
 * release restarted preview fetches while the user was still reading, and the
 * next open then queued behind those gateway calls (prod spinner 8–45s).
 */
const OPEN_CHAT_FOCUS_HOLD_MS = 12_000;

type LoadSpec = {
  warmup: boolean;
  limit: number;
  previewOnly: boolean;
  aroundUnread: boolean;
  aroundMessageId?: number | null;
  olderAbove?: number | null;
  newerBelow?: number | null;
  /** Neighbor/list warming — discarded if the voice dialog opens mid-flight. */
  background?: boolean;
};

const sharedLoads = new Map<number, Promise<ChatHistoryPageResult>>();
const sharedLoadLane = new Map<number, "foreground" | "background">();
const inFlightBackground = new Map<number, Promise<void>>();
const queued: Array<{
  chatId: number;
  peerUserId: number | null;
  spec: LoadSpec;
}> = [];
let backgroundActive = 0;
/** Bumped when the voice sheet opens so in-flight neighbor loads drop their paint. */
let historyPrefetchEpoch = 0;
/** While set, background list prefetch is paused so the open chat wins gateway time. */
let openChatLoadingId: number | null = null;
let openChatLoadingStaleTimer: ReturnType<typeof setTimeout> | null = null;
const OPEN_CHAT_LOADING_STALE_MS = 22_000;
/** Selected chat — neighbor history drain stays paused until the chat is closed. */
let openChatFocusId: number | null = null;
let openChatFocusUntilMs = 0;
let openChatFocusTimer: ReturnType<typeof setTimeout> | null = null;

function prefetchQueueSnapshot(): {
  queued: number;
  inFlight: number;
  backgroundActive: number;
  openChatLoadingId: number | null;
  openChatFocusId: number | null;
  focusHoldMsLeft: number;
} {
  return {
    queued: queued.length,
    inFlight: inFlightBackground.size,
    backgroundActive,
    openChatLoadingId,
    openChatFocusId,
    focusHoldMsLeft: openChatFocusId != null ? -1 : 0,
  };
}

export function isOpenChatFocusHoldActive(): boolean {
  return openChatFocusId != null;
}

function toPageResult(cached: CachedChatHistoryPage): ChatHistoryPageResult {
  const {
    fetchedAt: _fetchedAt,
    previewOnly: _previewOnly,
    aroundUnread: _aroundUnread,
    aroundMessageId: _aroundMessageId,
    ...page
  } = cached;
  return page;
}

function isFullPageSpec(spec: LoadSpec): boolean {
  return !spec.previewOnly && spec.limit >= MESSAGE_CHAT_HISTORY_PAGE_SIZE;
}

/**
 * Real open-chat load (not list preview / neighbor warm). Open uses a smaller
 * first-page limit (visible tail, often 16) than {@link MESSAGE_CHAT_HISTORY_PAGE_SIZE};
 * that must still supersede background sharedLoads or the UI joins a hung warm.
 */
function isForegroundOpenSpec(spec: LoadSpec): boolean {
  return !spec.previewOnly && spec.background !== true;
}

function toCacheAnchorSpec(spec: LoadSpec): ChatHistoryCacheAnchorSpec {
  return {
    aroundUnread: spec.aroundUnread,
    aroundMessageId: spec.aroundMessageId ?? null,
  };
}

export { shouldPrefetchHistoryAroundUnread, getOpenChatHistoryCacheAnchorSpec };

function resolveOpenLoadSpec(
  chat: Pick<MessageChatRowData, "telegram_chat_id" | "unread_count"> &
    Partial<Pick<MessageChatRowData, "last_message_telegram_id" | "last_read_inbox_message_id">>,
): LoadSpec {
  const session = resolveChatOpenSession(chat as MessageChatRowData);
  return {
    warmup: true,
    limit: session.fetch.limit,
    previewOnly: false,
    aroundUnread: session.fetch.aroundUnread,
    aroundMessageId: session.fetch.anchorMessageId,
    olderAbove: session.fetch.olderAbove,
    newerBelow: session.fetch.newerBelow,
  };
}

function resolveLoadSpec(
  chat: Pick<MessageChatRowData, "telegram_chat_id" | "unread_count">,
  options: { previewOnly: boolean; warmup?: boolean; limit?: number },
): LoadSpec {
  const aroundUnread = shouldPrefetchHistoryAroundUnread(chat);
  return {
    warmup: options.warmup === true,
    limit:
      typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
        ? Math.trunc(options.limit)
        : options.previewOnly
          ? MESSAGE_CHAT_HISTORY_PREVIEW_SIZE
          : MESSAGE_CHAT_HISTORY_PAGE_SIZE,
    previewOnly: options.previewOnly,
    aroundUnread,
  };
}

async function runHistoryLoad(
  chatId: number,
  peerUserId: number | null,
  spec: LoadSpec,
): Promise<ChatHistoryPageResult> {
  const started = Date.now();
  const epochAtStart = historyPrefetchEpoch;
  // Skip starting neighbor loads once the voice sheet is open — an in-flight
  // 80-row normalize mid-Join freezes createOffer / Close.
  if (
    spec.background &&
    (historyPrefetchEpoch !== epochAtStart ||
      isVoiceDialogUiOpen() ||
      isOpenChatFocusHoldActive())
  ) {
    logPageDisplay("messages_history_prefetch_dropped_voice_dialog", {
      chatId,
      count: 0,
      elapsedMs: Date.now() - started,
      previewOnly: spec.previewOnly,
      note: "skipped_before_fetch",
      reason: isVoiceDialogUiOpen()
        ? "voice_dialog"
        : isOpenChatFocusHoldActive()
          ? "open_chat_focus"
          : "epoch",
      ...prefetchQueueSnapshot(),
    });
    return {
      messages: [],
      chatKind: null,
      error: "voice_dialog_open",
      hasMoreOlder: false,
      nextBeforeMessageId: null,
      lastReadOutboxMessageId: null,
      lastReadInboxMessageId: null,
      memberCount: null,
      selfUserId: null,
    };
  }
  const result = await loadTelegramChatHistoryFirstPage(chatId, peerUserId, {
    warmup: spec.warmup,
    limit: spec.limit,
    aroundUnread: spec.aroundUnread,
    aroundMessageId: spec.aroundMessageId ?? null,
    olderAbove: spec.olderAbove ?? null,
    newerBelow: spec.newerBelow ?? null,
    background: spec.background === true,
  });
  // Neighbor prefetches that finish during Join used to parse + cache-notify on
  // the main thread beside createOffer (logs: history_prefetch_ok mid-dialog).
  // Same for open-chat focus hold — drop paint so voice soft-poll can recover.
  if (
    spec.background &&
    (historyPrefetchEpoch !== epochAtStart ||
      isVoiceDialogUiOpen() ||
      isOpenChatFocusHoldActive())
  ) {
    if (
      isOpenChatFocusHoldActive() &&
      openChatFocusId === chatId &&
      !result.error &&
      result.messages.length > 0
    ) {
      setCachedChatHistory(chatId, result, {
        previewOnly: spec.previewOnly,
        aroundUnread: spec.aroundUnread,
        aroundMessageId: spec.aroundMessageId ?? null,
      });
      logPageDisplay("messages_history_prefetch_ok", {
        chatId,
        count: result.messages.length,
        elapsedMs: Date.now() - started,
        previewOnly: spec.previewOnly,
        aroundUnread: spec.aroundUnread,
        aroundMessageId: spec.aroundMessageId ?? null,
        limit: spec.limit,
        lane: spec.previewOnly ? "preview" : "full",
        background: true,
        openChatFocus: true,
        ...prefetchQueueSnapshot(),
      });
    }
    logPageDisplay("messages_history_prefetch_dropped_voice_dialog", {
      chatId,
      count: result.messages.length,
      elapsedMs: Date.now() - started,
      previewOnly: spec.previewOnly,
      reason: isVoiceDialogUiOpen()
        ? "voice_dialog"
        : isOpenChatFocusHoldActive()
          ? "open_chat_focus"
          : "epoch",
      ...prefetchQueueSnapshot(),
    });
    return {
      messages: [],
      chatKind: null,
      error: "voice_dialog_open",
      hasMoreOlder: false,
      nextBeforeMessageId: null,
      lastReadOutboxMessageId: null,
      lastReadInboxMessageId: null,
      memberCount: null,
      selfUserId: null,
    };
  }
  if (!result.error && result.messages.length > 0) {
    setCachedChatHistory(chatId, result, {
      previewOnly: spec.previewOnly,
      aroundUnread: spec.aroundUnread,
      aroundMessageId: spec.aroundMessageId ?? null,
    });
    logPageDisplay("messages_history_prefetch_ok", {
      chatId,
      count: result.messages.length,
      elapsedMs: Date.now() - started,
      previewOnly: spec.previewOnly,
      aroundUnread: spec.aroundUnread,
      aroundMessageId: spec.aroundMessageId ?? null,
      limit: spec.limit,
      lane: spec.previewOnly ? "preview" : "full",
      background: spec.background === true,
      ...prefetchQueueSnapshot(),
    });
  } else if (result.error) {
    const shouldFallbackFromAroundUnread =
      spec.aroundUnread &&
      !spec.previewOnly &&
      (result.error.includes("offset must be non-positive") ||
        result.error.includes("history_failed"));
    if (shouldFallbackFromAroundUnread) {
      const fallback: LoadSpec = {
        ...spec,
        aroundUnread: false,
        aroundMessageId: null,
        olderAbove: null,
        newerBelow: null,
        limit: Math.min(spec.limit, MESSAGE_CHAT_HISTORY_PAGE_SIZE),
      };
      return runHistoryLoad(chatId, peerUserId, fallback);
    }
    logPageDisplay("messages_history_prefetch_skip", {
      chatId,
      error: result.error,
      elapsedMs: Date.now() - started,
      previewOnly: spec.previewOnly,
      aroundUnread: spec.aroundUnread,
      aroundMessageId: spec.aroundMessageId ?? null,
      limit: spec.limit,
      lane: spec.previewOnly ? "preview" : "full",
    });
  }
  return result;
}

function startSharedLoad(
  chatId: number,
  peerUserId: number | null,
  spec: LoadSpec,
): Promise<ChatHistoryPageResult> {
  const anchorSpec = toCacheAnchorSpec(spec);
  let existing = sharedLoads.get(chatId);
  if (existing && isForegroundOpenSpec(spec)) {
    const cached = getCachedChatHistory(chatId);
    if (
      cached &&
      cached.messages.length > 0 &&
      isChatHistoryCacheAnchorMatch(chatId, anchorSpec)
    ) {
      return Promise.resolve(toPageResult(cached));
    }
    if (sharedLoadLane.get(chatId) === "background") {
      sharedLoads.delete(chatId);
      sharedLoadLane.delete(chatId);
      existing = undefined;
      logPageDisplay("messages_history_open_supersede_background", {
        chatId,
        ...prefetchQueueSnapshot(),
      });
    }
  }
  if (existing) {
    // Foreground open (any first-page limit) or a full-page warm: coalesce, then
    // retry if the prior flight was dropped / empty.
    if (isForegroundOpenSpec(spec) || isFullPageSpec(spec)) {
      return existing.then(async (prior) => {
        if (
          prior.error &&
          !(
            prior.error === "voice_dialog_open" ||
            prior.error === "network_fetch_queue_cleared" ||
            (prior.messages.length === 0 && prior.error !== "invalid_chat_id")
          )
        ) {
          return prior;
        }
        if (
          prior.error === "voice_dialog_open" ||
          prior.error === "network_fetch_queue_cleared" ||
          (prior.messages.length === 0 && !prior.error)
        ) {
          if (sharedLoads.get(chatId) === existing) {
            sharedLoads.delete(chatId);
            sharedLoadLane.delete(chatId);
          }
        }
        if (prior.error && prior.messages.length === 0) {
          return runHistoryLoad(chatId, peerUserId, spec);
        }
        if (
          isChatHistoryCacheComplete(chatId) &&
          isChatHistoryCacheFresh(chatId) &&
          isChatHistoryCacheAnchorMatch(chatId, anchorSpec)
        ) {
          const cached = getCachedChatHistory(chatId);
          return cached ? toPageResult(cached) : prior;
        }
        if (sharedLoads.has(chatId)) {
          return sharedLoads.get(chatId)!;
        }
        return startSharedLoad(chatId, peerUserId, spec);
      });
    }
    return existing;
  }

  const lane: "foreground" | "background" =
    spec.background === true ? "background" : "foreground";
  const promise = runHistoryLoad(chatId, peerUserId, spec).finally(() => {
    if (sharedLoads.get(chatId) === promise) {
      sharedLoads.delete(chatId);
      sharedLoadLane.delete(chatId);
    }
  });
  sharedLoads.set(chatId, promise);
  sharedLoadLane.set(chatId, lane);
  return promise;
}

function scheduleBackgroundDrain(): void {
  if (openChatLoadingId != null || isChatListSyncInProgress()) return;
  // Voice UI owns gateway + main thread — pause neighbor history warming.
  if (isVoiceDialogUiOpen()) return;
  if (isOpenChatFocusHoldActive()) return;
  if (shouldPauseListBackgroundPrefetch()) return;
  if (backgroundActive >= MAX_BACKGROUND_CONCURRENT || queued.length === 0) return;

  const next = queued.shift();
  if (!next) return;

  const freshMs = next.spec.previewOnly ? PREVIEW_FRESH_MS : undefined;
  if (
    isChatHistoryCacheFresh(next.chatId, freshMs) &&
    isChatHistoryCacheAnchorMatch(next.chatId, toCacheAnchorSpec(next.spec))
  ) {
    scheduleBackgroundDrain();
    return;
  }
  if (sharedLoads.has(next.chatId)) {
    scheduleBackgroundDrain();
    return;
  }

  backgroundActive += 1;
  logPageDisplay("messages_history_prefetch_drain_start", {
    chatId: next.chatId,
    previewOnly: next.spec.previewOnly,
    ...prefetchQueueSnapshot(),
    level: "info",
  });
  const promise = startSharedLoad(next.chatId, next.peerUserId, next.spec)
    .finally(() => {
      backgroundActive -= 1;
      inFlightBackground.delete(next.chatId);
      setTimeout(() => scheduleBackgroundDrain(), TOP_CHAT_PREFETCH_INTERVAL_MS);
    });
  inFlightBackground.set(next.chatId, promise.then(() => undefined));
}

function enqueueBackgroundPrefetch(
  chatId: number,
  peerUserId: number | null | undefined,
  spec: LoadSpec,
  options?: { front?: boolean },
): void {
  if (!Number.isFinite(chatId)) return;
  if (openChatLoadingId != null && openChatLoadingId !== Math.trunc(chatId)) return;
  // Always queue while the open chat loads — drain resumes when it finishes.
  // Skipping enqueue here previously burned MessageChatRow's one-shot prefetch.
  // List sync: still enqueue (esp. front/open neighbors); drain waits until sync clears.
  if (isVoiceDialogUiOpen()) return;
  if (shouldPauseListBackgroundPrefetch() && !options?.front) return;
  // During open-chat focus hold, don't refill neighbor work that will compete
  // the moment the hold ends (rows keep remounting / viewport firing).
  if (isOpenChatFocusHoldActive() && !options?.front) return;

  const freshMs = spec.previewOnly ? PREVIEW_FRESH_MS : undefined;
  if (
    isChatHistoryCacheFresh(chatId, freshMs) &&
    isChatHistoryCacheAnchorMatch(chatId, toCacheAnchorSpec(spec))
  ) {
    return;
  }
  if (sharedLoads.has(chatId)) return;

  const existingIdx = queued.findIndex((row) => row.chatId === chatId);
  if (existingIdx >= 0) {
    queued.splice(existingIdx, 1);
  }

  if (queued.length + inFlightBackground.size >= PREFETCH_VISIBLE_MAX) {
    if (!options?.front) return;
    // Neighbors of the open chat: bump the oldest queued preview out.
    if (queued.length > 0) queued.pop();
  }

  const entry = {
    chatId,
    peerUserId: Number.isFinite(Number(peerUserId)) ? Number(peerUserId) : null,
    spec: { ...spec, background: true },
  };
  if (options?.front) {
    queued.unshift(entry);
  } else {
    queued.push(entry);
  }
  scheduleBackgroundDrain();
}

/** Open chat history — highest priority, deduped, pauses background prefetch. */
export async function loadOpenChatHistoryFirstPage(
  chatId: number,
  peerUserId: number | null | undefined,
  chat?: Pick<MessageChatRowData, "telegram_chat_id" | "unread_count"> | null,
  options?: { holdGate?: boolean },
): Promise<ChatHistoryPageResult> {
  if (!Number.isFinite(chatId)) {
    return {
      messages: [],
      chatKind: null,
      error: "invalid_chat_id",
      hasMoreOlder: false,
      nextBeforeMessageId: null,
      lastReadOutboxMessageId: null,
      lastReadInboxMessageId: null,
      memberCount: null,
      selfUserId: null,
    };
  }

  const spec = resolveOpenLoadSpec(chat ?? { telegram_chat_id: chatId, unread_count: 0 });
  const anchorSpec = toCacheAnchorSpec(spec);
  const holdGate = options?.holdGate !== false;

  // Cold start restores the last chat and used to occupy TDLib before the
  // visible dialog list filled (prod: 2-row seed, then lazy remainder).
  if (holdGate && !isChatListFirstScreenReadyForCatalogWarm()) {
    logPageDisplay("messages_history_wait_chat_list_first_screen", {
      chatId: Math.trunc(chatId),
    });
    await waitForChatListFirstScreenReadyForCatalogWarm(
      CHAT_LIST_FIRST_SCREEN_HISTORY_WAIT_MS,
    );
  }

  if (holdGate) openChatLoadingId = chatId;
  // Hold neighbor drain + list remainder for the whole open fetch (not only the
  // short gesture focus window) so history is not starved by chats forceFull.
  if (holdGate) {
    // Previous chat's 502 retry loop was still hitting the gateway (logs:
    // chat A keeps HTTP_502 while chat B is opening).
    abandonForegroundHistoryFlightsExcept(chatId);
    setOpenChatFocusHold(chatId, {
      holdMs: Math.max(OPEN_CHAT_FOCUS_HOLD_MS, OPEN_CHAT_LOADING_STALE_MS),
      clearQueued: true,
    });
    // Drop in-flight chat-list / load-more / profile bodies before the history
    // critical fetch is even queued (gateway TDLib is single-worker).
    abortIosCompetingReads();
  }
  if (queued.length > 0) {
    const dropped = queued.length;
    queued.length = 0;
    logPageDisplay("messages_history_prefetch_queue_cleared_open", {
      chatId,
      dropped,
      ...prefetchQueueSnapshot(),
    });
  }
  if (holdGate && openChatLoadingStaleTimer != null) {
    clearTimeout(openChatLoadingStaleTimer);
    openChatLoadingStaleTimer = null;
  }
  if (holdGate) openChatLoadingStaleTimer = setTimeout(() => {
    openChatLoadingStaleTimer = null;
    if (openChatLoadingId !== chatId) return;
    openChatLoadingId = null;
    logPageDisplay("messages_history_open_loading_stale", {
      chatId,
      staleMs: OPEN_CHAT_LOADING_STALE_MS,
      ...prefetchQueueSnapshot(),
    });
    scheduleBackgroundDrain();
  }, OPEN_CHAT_LOADING_STALE_MS);
  try {
    const cached = getCachedChatHistory(chatId);
    if (
      cached &&
      !cached.previewOnly &&
      isChatHistoryCacheFresh(chatId) &&
      isChatHistoryCacheAnchorMatch(chatId, anchorSpec)
    ) {
      const needsMemberCount =
        cached.memberCount == null &&
        cached.chatKind != null &&
        cached.chatKind !== "private";
      if (!needsMemberCount) {
        pokeChatHistoryCacheListeners(chatId);
        return toPageResult(cached);
      }
      // Group/channel cache without member_count — refetch so the header can show
      // participants (TDLib FullInfo). Keep falling through to the shared load.
    }
    return await startSharedLoad(chatId, peerUserId ?? null, spec);
  } finally {
    if (holdGate && openChatLoadingStaleTimer != null) {
      clearTimeout(openChatLoadingStaleTimer);
      openChatLoadingStaleTimer = null;
    }
    if (holdGate && openChatLoadingId === chatId) {
      openChatLoadingId = null;
    }
    scheduleBackgroundDrain();
  }
}

/** True while the open chat is loading history (background prefetch is paused). */
export function isOpenChatHistoryLoading(): boolean {
  return openChatLoadingId != null;
}

/** Compact list must not keep the open-chat gateway gate latched from a stray warm. */
export function releaseOpenChatLoadingGateForCompactList(): void {
  if (!readAuthenticatedHomeCompactChatLayoutSync() || isCompactChatRouteActive()) return;
  if (openChatLoadingId == null) return;
  const chatId = openChatLoadingId;
  openChatLoadingId = null;
  if (openChatLoadingStaleTimer != null) {
    clearTimeout(openChatLoadingStaleTimer);
    openChatLoadingStaleTimer = null;
  }
  logPageDisplay("messages_history_open_loading_gate_release", {
    chatId,
    reason: "compact_list",
    ...prefetchQueueSnapshot(),
  });
  scheduleBackgroundDrain();
}

/** Drop a stuck coalesced load so compact open can start a fresh foreground fetch. */
export function resetSharedOpenChatHistoryLoad(chatId: number): void {
  if (!Number.isFinite(chatId)) return;
  const id = Math.trunc(chatId);
  sharedLoads.delete(id);
  sharedLoadLane.delete(id);
  abandonForegroundHistoryFlightsForChat(id);
  if (openChatLoadingId === id) {
    openChatLoadingId = null;
    if (openChatLoadingStaleTimer != null) {
      clearTimeout(openChatLoadingStaleTimer);
      openChatLoadingStaleTimer = null;
    }
  }
  logPageDisplay("messages_history_open_shared_reset", {
    chatId: id,
    ...prefetchQueueSnapshot(),
  });
  scheduleBackgroundDrain();
}

/**
 * Pause neighbor history drain after selecting a chat so voice strip / open
 * history / soft getGroupCall are not starved by list warming.
 */
export function setOpenChatFocusHold(
  chatId: number | null,
  options?: { holdMs?: number; clearQueued?: boolean },
): void {
  if (openChatFocusTimer != null) {
    clearTimeout(openChatFocusTimer);
    openChatFocusTimer = null;
  }
  if (chatId == null || !Number.isFinite(chatId)) {
    openChatFocusId = null;
    openChatFocusUntilMs = 0;
    setActiveOpenHistoryChatId(null);
    logPageDisplay("messages_history_prefetch_focus_cleared", {
      ...prefetchQueueSnapshot(),
    });
    scheduleBackgroundDrain();
    return;
  }
  const clearQueued = options?.clearQueued !== false;
  openChatFocusId = Math.trunc(chatId);
  // Keep the hold until the chat is closed. Callers may still pass holdMs.
  openChatFocusUntilMs = Number.MAX_SAFE_INTEGER;
  setActiveOpenHistoryChatId(openChatFocusId);
  // Invalidate in-flight neighbor loads so they don't cache/normalize on focus.
  historyPrefetchEpoch += 1;
  abandonForegroundHistoryFlightsExcept(openChatFocusId);
  abortBackgroundHistoryFetches();
  abortIosCompetingReads();
  let dropped = 0;
  if (clearQueued && queued.length > 0) {
    dropped = queued.length;
    queued.length = 0;
  }
  logPageDisplay("messages_history_prefetch_focus_hold", {
    chatId: openChatFocusId,
    holdMs: options?.holdMs ?? OPEN_CHAT_FOCUS_HOLD_MS,
    dropped,
    ...prefetchQueueSnapshot(),
    level: "info",
  });
}

/** Prefetch a short preview page when a list row scrolls into view. */
export function prefetchChatHistory(
  chat: Pick<MessageChatRowData, "telegram_chat_id" | "peer_user_id" | "unread_count">,
): void {
  enqueueBackgroundPrefetch(
    chat.telegram_chat_id,
    chat.peer_user_id ?? null,
    resolveLoadSpec(chat, { previewOnly: true }),
  );
}

/**
 * Warm neighbors of the open chat (tdesktop-style fast switch).
 * Full open-spec for ±radius list neighbors; preview for the rest of `visible`.
 */
export function prefetchVisibleChatNeighbors(
  chats: readonly MessageChatRowData[],
  selectedChatId: number | null | undefined,
  options?: { radius?: number; /** Search/recents column-reverse: visual top is at the end. */ visualTopAtEnd?: boolean },
): void {
  if (chats.length === 0) return;
  if (shouldPauseListBackgroundPrefetch()) return;
  if (isOpenChatFocusHoldActive()) {
    logPageDisplay("messages_history_prefetch_neighbors_deferred_focus", {
      selectedChatId: selectedChatId ?? null,
      visible: chats.length,
      ...prefetchQueueSnapshot(),
      level: "info",
    });
    return;
  }
  const radius =
    typeof options?.radius === "number" && options.radius > 0
      ? Math.trunc(options.radius)
      : 2;
  const selectedIdx =
    selectedChatId != null && Number.isFinite(selectedChatId)
      ? chats.findIndex((row) => row.telegram_chat_id === selectedChatId)
      : -1;

  // Neighbors of the open chat — full page, front of queue.
  for (let i = 0; i < chats.length; i++) {
    const chat = chats[i]!;
    if (selectedChatId != null && chat.telegram_chat_id === selectedChatId) {
      continue;
    }
    const nearSelected =
      selectedIdx >= 0 && Math.abs(i - selectedIdx) <= radius;
    if (nearSelected) {
      enqueueBackgroundPrefetch(
        chat.telegram_chat_id,
        chat.peer_user_id ?? null,
        resolveOpenLoadSpec(chat),
        { front: true },
      );
    }
  }

  // Visible-first preview batch: walk visual top → bottom.
  const visualTopAtEnd = options?.visualTopAtEnd === true;
  let previewBudget = VISIBLE_PREVIEW_BATCH;
  if (visualTopAtEnd) {
    for (let i = chats.length - 1; i >= 0 && previewBudget > 0; i--) {
      const chat = chats[i]!;
      if (selectedChatId != null && chat.telegram_chat_id === selectedChatId) {
        continue;
      }
      if (selectedIdx >= 0 && Math.abs(i - selectedIdx) <= radius) {
        continue;
      }
      enqueueBackgroundPrefetch(
        chat.telegram_chat_id,
        chat.peer_user_id ?? null,
        resolveLoadSpec(chat, { previewOnly: true }),
      );
      previewBudget -= 1;
    }
  } else {
    for (let i = 0; i < chats.length && previewBudget > 0; i++) {
      const chat = chats[i]!;
      if (selectedChatId != null && chat.telegram_chat_id === selectedChatId) {
        continue;
      }
      if (selectedIdx >= 0 && Math.abs(i - selectedIdx) <= radius) {
        continue;
      }
      enqueueBackgroundPrefetch(
        chat.telegram_chat_id,
        chat.peer_user_id ?? null,
        resolveLoadSpec(chat, { previewOnly: true }),
      );
      previewBudget -= 1;
    }
  }
}

/**
 * Start the history HTTP request inside the tap gesture. iOS Telegram WebView
 * often never dispatches a fetch that begins later in a route effect, so the
 * UI sits on `messages_history_load_start` with nothing sent to the gateway.
 */
export function primeOpenChatHistoryFromGesture(
  chat: Pick<MessageChatRowData, "telegram_chat_id" | "peer_user_id" | "unread_count">,
): void {
  const chatId = chat.telegram_chat_id;
  if (!Number.isFinite(chatId)) return;
  // A reset drops the shared promise but the HTTP call keeps running. Joining
  // the foreground load avoids a second around/tail request for the same open.
  if (sharedLoads.has(chatId) && sharedLoadLane.get(chatId) === "foreground") {
    logPageDisplay("messages_history_gesture_prime_join", { chatId });
    void loadOpenChatHistoryFirstPage(chatId, chat.peer_user_id ?? null, chat);
    return;
  }
  resetSharedOpenChatHistoryLoad(chatId);
  logPageDisplay("messages_history_gesture_prime", { chatId });
  void loadOpenChatHistoryFirstPage(chatId, chat.peer_user_id ?? null, chat);
}

/** Warm the open chat — shares the same in-flight load as {@link loadOpenChatHistoryFirstPage}. */
export function prefetchChatHistoryPriority(
  chat: Pick<MessageChatRowData, "telegram_chat_id" | "peer_user_id" | "unread_count">,
): void {
  // Compact home list: full open load sets openChatLoadingId and blocks the gateway
  // before the user reaches `/messages/chat` (logs: prefetch_ok on main with UI frozen).
  if (
    readAuthenticatedHomeCompactChatLayoutSync() &&
    !isCompactChatRouteActive()
  ) {
    logPageDisplay("messages_history_priority_prefetch_skip", {
      chatId: chat.telegram_chat_id,
      reason: "compact_list",
    });
    return;
  }
  const chatId = chat.telegram_chat_id;
  if (!Number.isFinite(chatId)) return;
  const spec = resolveOpenLoadSpec(chat);
  const anchorSpec = toCacheAnchorSpec(spec);
  const cached = getCachedChatHistory(chatId);
  if (cached && cached.messages.length > 0) {
    pokeChatHistoryCacheListeners(chatId);
    logPageDisplay("messages_history_compact_route_cache_poke", {
      chatId,
      count: cached.messages.length,
      previewOnly: cached.previewOnly === true,
    });
  }
  // Full fresh page only — never skip upgrading a preview-only cache.
  if (
    cached &&
    !cached.previewOnly &&
    isChatHistoryCacheFresh(chatId) &&
    isChatHistoryCacheAnchorMatch(chatId, anchorSpec)
  ) {
    return;
  }
  const inFlight = sharedLoads.get(chatId);
  if (inFlight && sharedLoadLane.get(chatId) === "foreground") {
    logPageDisplay("messages_history_compact_route_prefetch_join", { chatId });
    void inFlight.finally(() => {
      pokeChatHistoryCacheListeners(chatId);
    });
    return;
  }
  if (inFlight) {
    // Background neighbor/preview warm — supersede so open does not join a
    // flight that may already be orphaned in the network queue.
    logPageDisplay("messages_history_compact_route_prefetch_supersede", {
      chatId,
      lane: sharedLoadLane.get(chatId) ?? null,
    });
  }
  if (isCompactChatRouteActive()) {
    logPageDisplay("messages_history_compact_route_prefetch", {
      chatId,
      uiLatch: true,
    });
  }
  logPageDisplay("messages_history_open_load_begin", { chatId });
  void loadOpenChatHistoryFirstPage(chatId, chat.peer_user_id ?? null, chat).then(
    (page) => {
      if (!page.error && page.messages.length > 0) {
        pokeChatHistoryCacheListeners(chatId);
      }
    },
  );
}

/** @deprecated Use viewport-driven {@link prefetchChatHistory} from visible rows. */
export function prefetchChatHistoryForList(
  chats: readonly MessageChatRowData[],
  options?: { skipChatId?: number | null },
): void {
  if (chats.length === 0) return;
  const skipId = options?.skipChatId ?? null;
  for (const chat of chats) {
    if (skipId != null && chat.telegram_chat_id === skipId) continue;
    if (queued.length + inFlightBackground.size >= PREFETCH_VISIBLE_MAX) break;
    prefetchChatHistory(chat);
  }
}

/** True when a usable first page is already in memory. */
export function hasPrefetchedChatHistory(chatId: number): boolean {
  const cached = getCachedChatHistory(chatId);
  return cached != null && cached.messages.length > 0 && !cached.error;
}

/** Drop queued neighbor history work when the voice sheet opens. */
export function clearQueuedHistoryPrefetchForVoiceDialog(): void {
  historyPrefetchEpoch += 1;
  if (queued.length > 0) {
    logPageDisplay("messages_history_prefetch_queue_cleared_voice_dialog", {
      dropped: queued.length,
      inFlight: inFlightBackground.size,
    });
    queued.length = 0;
  }
}

if (typeof window !== "undefined") {
  subscribeVoiceDialogUiOpen((open) => {
    if (open) clearQueuedHistoryPrefetchForVoiceDialog();
  });
  subscribeChatListSyncStatus(() => {
    if (!isChatListSyncInProgress()) scheduleBackgroundDrain();
  });
}
