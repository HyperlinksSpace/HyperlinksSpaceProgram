import {
  chatListScrollCatalogPartial,
  chatListScrollHasMore,
  getChatListLoadedThrough,
  repairChatListPaginationFromClient,
} from "./chatListScrollPagination";

/**
 * Append the next 20-row chat-list slice when the user nears the spinner, or
 * while idle away from the tail (background warm). One in-flight page only —
 * do not chain the following batch from the scroll path (near-edge / idle
 * schedules the next page separately).
 */
export type ChatListScrollPageLoader = (options: {
  fromScroll: true;
  fromBackground?: boolean;
  allowAvatarResync?: boolean;
}) => Promise<void>;

let scrollPageLoader: ChatListScrollPageLoader | null = null;
let scrollLoadPromise: Promise<void> | null = null;
/** When the current scroll-page loader was started (0 = none). */
let scrollLoadStartedAtMs = 0;

/** Drop a hung scroll-page promise so warm/scroll can start the next offset. */
export const CHAT_LIST_CATALOG_SCROLL_PAGE_STUCK_MS = 6_000;

export function registerChatListScrollPageLoader(loader: ChatListScrollPageLoader | null): void {
  scrollPageLoader = loader;
}

export function isChatListCatalogScrollPagePromiseInFlight(): boolean {
  return scrollLoadPromise != null;
}

/**
 * Drop a coalesce/no-op scroll promise so idle warm can start the next page.
 * Only safe when no real scroll fetch reservation is active.
 */
export function clearIdleChatListCatalogScrollPagePromise(): void {
  scrollLoadPromise = null;
  scrollLoadStartedAtMs = 0;
}

/**
 * True when a scroll-page loader has been pending longer than {@link maxAgeMs}.
 * A hung `loadChats` (or a lost finally) left the spinner on with no further
 * `/chats?offset=` traffic after the last successful page.
 */
export function isChatListCatalogScrollPagePromiseStuck(
  maxAgeMs: number = CHAT_LIST_CATALOG_SCROLL_PAGE_STUCK_MS,
): boolean {
  if (scrollLoadPromise == null || scrollLoadStartedAtMs <= 0) return false;
  return Date.now() - scrollLoadStartedAtMs >= maxAgeMs;
}

/**
 * Clear a stuck scroll-page promise so the next warm/scroll kick can fetch.
 * Returns true when a stuck promise was dropped.
 */
export function forceResetStuckChatListCatalogScrollPage(
  maxAgeMs: number = CHAT_LIST_CATALOG_SCROLL_PAGE_STUCK_MS,
): boolean {
  if (!isChatListCatalogScrollPagePromiseStuck(maxAgeMs)) return false;
  scrollLoadPromise = null;
  scrollLoadStartedAtMs = 0;
  return true;
}

export function requestChatListCatalogNextPage(
  loadedChatCount: number,
  serverTotal: number,
  options?: { allowAvatarResync?: boolean; fromBackground?: boolean },
): boolean {
  repairChatListPaginationFromClient(loadedChatCount, serverTotal);
  const loadedThrough = Math.max(getChatListLoadedThrough(), loadedChatCount);
  if (serverTotal > 0 && loadedThrough >= serverTotal) return false;
  if (!chatListScrollHasMore()) return false;
  if (!scrollPageLoader) return false;
  // Hung loader — drop it so this kick can start offset N+20.
  if (forceResetStuckChatListCatalogScrollPage()) {
    /* recovered; fall through and start a fresh page */
  }
  // Already fetching this approach — next near-edge scroll / idle tick retries.
  if (scrollLoadPromise) return false;

  scrollLoadStartedAtMs = Date.now();
  scrollLoadPromise = scrollPageLoader({
    fromScroll: true,
    fromBackground: options?.fromBackground === true,
    allowAvatarResync: options?.allowAvatarResync,
  }).finally(() => {
    scrollLoadPromise = null;
    scrollLoadStartedAtMs = 0;
  });
  return true;
}

/** Gateway tier paging only after scroll slices caught up (Telegram Web defers bulk sync). */
export function chatListGatewayLoadMoreAllowed(
  loadedChatCount: number,
  serverTotal: number,
): boolean {
  return !chatListScrollCatalogPartial(loadedChatCount, serverTotal);
}
