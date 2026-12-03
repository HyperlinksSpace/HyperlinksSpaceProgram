import {
  chatListScrollCatalogPartial,
  chatListScrollHasMore,
  getChatListLoadedThrough,
  repairChatListPaginationFromClient,
} from "./chatListScrollPagination";

/**
 * Telegram Desktop `DialogsWidget::loadDialogs`: append the next slice from the
 * current loaded-through cursor and chain until the server total is reached.
 * Coalesces overlapping requests like swap jettons `requestSwapJettonsNextPage`.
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

  const run = async () => {
    await scrollPageLoader!({
      fromScroll: true,
      allowAvatarResync: options?.allowAvatarResync,
    });
  };

  if (scrollLoadPromise) {
    void scrollLoadPromise.finally(() => {
      if (!chatListScrollHasMore()) return;
      scrollLoadPromise = run().finally(() => {
        scrollLoadPromise = null;
      });
    });
    return true;
  }

  scrollLoadPromise = run().finally(() => {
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
