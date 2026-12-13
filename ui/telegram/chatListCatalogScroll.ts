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
  // Already fetching this approach — next near-edge scroll / idle tick retries.
  if (scrollLoadPromise) return false;

  scrollLoadPromise = scrollPageLoader({
    fromScroll: true,
    fromBackground: options?.fromBackground === true,
    allowAvatarResync: options?.allowAvatarResync,
  }).finally(() => {
    scrollLoadPromise = null;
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
