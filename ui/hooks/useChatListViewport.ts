import { startTransition, useCallback, useEffect, useState } from "react";

/**
 * Virtualization paints the visible band (telegram-tt / Desktop).
 * Catalog GETs use Desktop-sized slices ({@link CHAT_LIST_API_PAGE_SIZE}); the UI
 * keeps filling until the gateway total is reached (DialogsWidget::loadDialogs).
 */
export const CHAT_LIST_SLICE = 2000;
/** Rows added per near-bottom expansion when the window is still capped. */
export const CHAT_LIST_EXPAND_BY = 2000;
/** Unused: reveal is immediate. Kept so existing imports keep compiling. */
export const CHAT_LIST_AUTO_REVEAL_MS = 0;

/**
 * First GET for the chat list — only the first viewport (titles + previews), then
 * the remainder is pulled into cache in one bulk pass ({@link CHAT_LIST_API_PAGE_SIZE}).
 * Matches Desktop `kDialogsFirstLoad` (~20) and our gateway STABLE_TOP_FIRST_PAINT.
 */
export const CHAT_LIST_FIRST_SCREEN_SIZE = 20;
/**
 * Remainder / bulk catalog GET size — Telegram Desktop `kDialogsPerPage` (500).
 * Swap jettons keep page size 25 for the first screen, then fill the rest in cache.
 */
export const CHAT_LIST_API_PAGE_SIZE = 500;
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
