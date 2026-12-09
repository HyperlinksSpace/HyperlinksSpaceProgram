import {
  chatListScrollCatalogPartial,
  chatListScrollHasMore,
  getChatListLoadedThrough,
  repairChatListPaginationFromClient,
} from "./chatListScrollPagination";

/**
 * Append the next 20-row chat-list slice when the user nears the spinner.
 * One in-flight page only — do not chain the following batch (scroll will
 * prefetch again on the next approach).
 */
export type ChatListScrollPageLoader = (options: {
  fromScroll: true;
  allowAvatarResync?: boolean;
}) => Promise<void>;

let scrollPageLoader: ChatListScrollPageLoader | null = null;
let scrollLoadPromise: Promise<void> | null = null;

export function registerChatListScrollPageLoader(loader: ChatListScrollPageLoader | null): void {
  scrollPageLoader = loader;
}

export function requestChatListCatalogNextPage(
  loadedChatCount: number,
  serverTotal: number,
  options?: { allowAvatarResync?: boolean },
): boolean {
  repairChatListPaginationFromClient(loadedChatCount, serverTotal);
  const loadedThrough = Math.max(getChatListLoadedThrough(), loadedChatCount);
  if (serverTotal > 0 && loadedThrough >= serverTotal) return false;
  if (!chatListScrollHasMore()) return false;
  if (!scrollPageLoader) return false;
  // Already fetching this approach — next near-edge scroll will retry.
  if (scrollLoadPromise) return false;

  scrollLoadPromise = scrollPageLoader({
    fromScroll: true,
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
