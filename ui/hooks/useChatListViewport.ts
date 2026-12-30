import { startTransition, useCallback, useEffect, useState } from "react";

/**
 * Virtualization paints the visible band (telegram-tt / Desktop).
 * Catalog GETs use scroll batches of {@link CHAT_LIST_API_PAGE_SIZE}; the next
 * page prefetches near the bottom spinner and also warms in the background
 * while the viewport is away from the tail.
 */
export const CHAT_LIST_SLICE = 2000;
/** Rows added per near-bottom expansion when the window is still capped. */
export const CHAT_LIST_EXPAND_BY = 2000;
/** Unused: reveal is immediate. Kept so existing imports keep compiling. */
export const CHAT_LIST_AUTO_REVEAL_MS = 0;

/**
 * First GET + each scroll page — 20 chats, then a spinner row at the tail until
 * the next batch lands (row 21 / 41 / …).
 */
export const CHAT_LIST_FIRST_SCREEN_SIZE = 20;
/** Scroll / catalog page size — matches {@link CHAT_LIST_FIRST_SCREEN_SIZE}. */
export const CHAT_LIST_API_PAGE_SIZE = 20;

/**
 * Visible first screen is filled when 20 rows are painted, or the ordered seed
 * finished and the account has fewer chats. A short gateway totalCount during
 * seeding is the current cache size, not the real catalog end.
 */
export function isChatListVisibleFirstScreenFilled(
  loadedCount: number,
  totalCount: number,
  sync?: {
    stableTopReady?: boolean;
    inProgress?: boolean;
    cachedCount?: number;
  } | null,
): boolean {
  const loaded = Math.max(0, loadedCount);
  if (loaded >= CHAT_LIST_FIRST_SCREEN_SIZE) return true;
  if (loaded <= 0) return false;
  const cached = Math.max(0, sync?.cachedCount ?? 0);
  const stillSeeding =
    sync?.stableTopReady !== true ||
    sync?.inProgress === true ||
    cached > loaded;
  if (stillSeeding) return false;
  if (totalCount > 0 && loaded >= totalCount) return true;
  if (cached > 0 && loaded >= cached) return true;
  return false;
}
/** Gateway first-paint main-list cap — matches INITIAL_MAIN_CHAT_SYNC_LIMIT. */
export const CHAT_LIST_INITIAL_SYNC_LIMIT = 2000;

export type UseChatListViewportOptions = {
  /** When true, grow the reveal window until totalCount. Default true. */
  autoReveal?: boolean;
};

export function useChatListViewport(
  totalCount: number,
  options: UseChatListViewportOptions = {},
) {
  const autoReveal = options.autoReveal !== false;
  const [viewportCount, setViewportCount] = useState(() =>
    totalCount > 0 ? totalCount : 0,
  );

  useEffect(() => {
    if (autoReveal) return;
    setViewportCount((prev) => {
      if (totalCount <= 0) return 0;
      // Never shrink a painted window back to a tiny first slice (search exit).
      if (prev > totalCount) return totalCount;
      if (prev <= 0) return totalCount;
      return prev;
    });
  }, [autoReveal, totalCount]);

  const expandViewport = useCallback(() => {
    startTransition(() => {
      setViewportCount((prev) => Math.min(totalCount, Math.max(prev, totalCount)));
    });
  }, [totalCount]);

  // autoReveal must not lag one frame behind displayListItems growth — that
  // sliced the catalog tail and delayed scroll prefetch (lazy batch loads).
  const effectiveViewportCount = autoReveal ? totalCount : viewportCount;

  return {
    viewportCount: effectiveViewportCount,
    expandViewport,
    canExpandViewport: effectiveViewportCount < totalCount,
  };
}
