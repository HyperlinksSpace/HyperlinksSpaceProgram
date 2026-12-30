import { CHAT_LIST_API_PAGE_SIZE } from "../hooks/useChatListViewport";

/**
 * Telegram Desktop dialogs list cursor:
 * - first paint loads a page
 * - next GET uses offset = already-loaded row count (not assumed full pages)
 * - keep requesting until loadedThrough >= server total
 *
 * Fixed page-index math (loadedPages * PAGE_SIZE) skipped short first pages and
 * left gaps when the gateway cache grew after a partial seed.
 */

/** Highest exclusive catalog offset successfully applied (row count through). */
let loadedThrough = 0;
/** Next GET offset reserved for an in-flight scroll/catalog fetch. */
let nextOffset = 0;
/** More rows available from GET /chats relative to {@link loadedThrough}. */
let hasMore = true;
let scrollFetchInFlight = false;
let generation = 0;
/**
 * First GET at offset 0 establishes the catalog head. Silent polls repeat offset 0
 * — they must not advance {@link loadedThrough} as extra pages.
 */
let offset0CatalogPageCommitted = false;

const MAX_RANKING_REFRESH_PAGES = 8;

export function resetChatListScrollPagination(): void {
  generation += 1;
  loadedThrough = 0;
  nextOffset = 0;
  hasMore = true;
  scrollFetchInFlight = false;
  offset0CatalogPageCommitted = false;
}

export function chatListScrollPaginationGeneration(): number {
  return generation;
}

/** 1-based page count for logging / ranking refresh budgeting. */
export function getChatListLoadedPages(): number {
  if (loadedThrough <= 0) return 0;
  return Math.max(1, Math.ceil(loadedThrough / CHAT_LIST_API_PAGE_SIZE));
}

export function getChatListLoadedThrough(): number {
  return loadedThrough;
}

export function chatListScrollHasMore(): boolean {
  return hasMore;
}

/**
 * Soft / warming first paint can report totalCount=1 before the ordered seed
 * finishes. Keep hasMore so background + silent polls continue until stable.
 */
export function markChatListCatalogStillSeeding(): void {
  hasMore = true;
}

export function resolveChatListFetchOffset(options?: {
  fromScroll?: boolean;
  pageOffset?: number;
}): number {
  if (options?.fromScroll === true) {
    return takeChatListScrollFetchOffset();
  }
  return Math.max(0, options?.pageOffset ?? 0);
}

/**
 * Reserve the next catalog offset at the loaded tail (Desktop loadDialogs cursor).
 */
export function takeChatListScrollFetchOffset(): number {
  const offset = Math.max(loadedThrough, nextOffset);
  nextOffset = offset + CHAT_LIST_API_PAGE_SIZE;
  return offset;
}

/** Undo {@link takeChatListScrollFetchOffset} when the scroll fetch did not succeed. */
export function rollbackChatListScrollFetchReservation(): void {
  if (nextOffset > loadedThrough) {
    nextOffset = loadedThrough;
  }
}

/** Keep next-page cursor aligned to the painted row count vs server total. */
export function repairChatListPaginationFromClient(
  loadedChatCount: number,
  totalCount: number,
): void {
  if (loadedChatCount <= 0) return;
  loadedThrough = Math.max(loadedThrough, loadedChatCount);
  if (nextOffset < loadedThrough) {
    nextOffset = loadedThrough;
  }
  hasMore = totalCount > 0 ? loadedThrough < totalCount : hasMore;
}

/** True while scroll catalog still has unfetched rows vs server total. */
export function chatListScrollCatalogPartial(
  loadedChatCount: number,
  totalCount: number,
): boolean {
  const through = Math.max(loadedThrough, loadedChatCount);
  if (totalCount <= 0) return hasMore && through > 0;
  return hasMore && through < totalCount;
}

export function chatListPaginationFullyLoaded(
  loadedChatCount: number,
  totalCount: number,
): boolean {
  if (totalCount <= 0) return !hasMore;
  return Math.max(loadedThrough, loadedChatCount) >= totalCount;
}

export function beginChatListScrollPageFetch(): boolean {
  if (!hasMore) return false;
  if (scrollFetchInFlight) return false;
  scrollFetchInFlight = true;
  return true;
}

export function endChatListScrollPageFetch(): void {
  scrollFetchInFlight = false;
}

export function isChatListScrollPageFetchInFlight(): boolean {
  return scrollFetchInFlight;
}

/** Clear an orphaned in-flight latch when the loader promise is gone. */
export function forceEndChatListScrollPageFetch(): void {
  scrollFetchInFlight = false;
}

/**
 * Update scroll pagination after a paged GET succeeded.
 * Uses the actual offset + row count — not assumed full pages.
 */
export function noteChatListPageLoaded(
  pageOffset: number,
  rowCount: number,
  totalCount: number,
): void {
  if (rowCount <= 0) {
    if (pageOffset === 0) {
      // Empty/duplicate offset-0 must not wipe an in-progress catalog warm.
      if (offset0CatalogPageCommitted || loadedThrough > 0) {
        if (totalCount > 0) {
          hasMore = loadedThrough < totalCount;
        }
        return;
      }
      hasMore = false;
      loadedThrough = 0;
      nextOffset = 0;
    } else {
      hasMore = false;
    }
    return;
  }
  // Duplicate offset-0 polls must not rewind the cursor. A later first-screen
  // refill can still grow a short seed (prod painted 2 rows, then stuck).
  if (pageOffset === 0 && offset0CatalogPageCommitted) {
    if (rowCount > loadedThrough) {
      loadedThrough = rowCount;
      if (nextOffset < loadedThrough) {
        nextOffset = loadedThrough;
      }
    }
    if (totalCount > 0) {
      hasMore = loadedThrough < totalCount;
    } else {
      hasMore = loadedThrough < CHAT_LIST_API_PAGE_SIZE || hasMore;
    }
    return;
  }
  if (pageOffset === 0) {
    offset0CatalogPageCommitted = true;
  }
  const through = pageOffset + rowCount;
  loadedThrough = Math.max(loadedThrough, through);
  if (nextOffset < loadedThrough) {
    nextOffset = loadedThrough;
  }
  hasMore =
    totalCount <= 0
      ? rowCount >= CHAT_LIST_API_PAGE_SIZE
      : loadedThrough < totalCount;
}

export function syncChatListPaginationAfterFullLoad(
  rowCount: number,
  totalCount: number,
): void {
  if (rowCount <= 0) {
    loadedThrough = 0;
    nextOffset = 0;
    hasMore = false;
    offset0CatalogPageCommitted = false;
    return;
  }
  loadedThrough = rowCount;
  nextOffset = rowCount;
  offset0CatalogPageCommitted = true;
  hasMore = totalCount > 0 ? rowCount < totalCount : false;
}

export function rankingRefreshPageCount(): number {
  return Math.min(Math.max(getChatListLoadedPages(), 1), MAX_RANKING_REFRESH_PAGES);
}

export function rankingRefreshOffsetForPage(pageIndex: number): number {
  return Math.max(0, (pageIndex - 1) * CHAT_LIST_API_PAGE_SIZE);
}
