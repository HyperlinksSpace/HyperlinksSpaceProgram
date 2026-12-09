/**
 * Shared scroll/catalog page size for Messages chat list and Swap currency table.
 * Chat list batches are 20 (see CHAT_LIST_API_PAGE_SIZE); swap keeps the same
 * slice so near-bottom prefetch math stays consistent.
 */
export const LIST_SCROLL_PAGE_SIZE = 20;

/**
 * Start the next chat-list catalog GET this many rows before the loaded tail /
 * spinner (21st / 41st / …). Large enough that the batch is usually ready by
 * the time the spinner would show; smaller than a full page so one approach
 * cannot auto-chain into the following batch.
 */
export const LIST_SCROLL_CATALOG_TAIL_LEAD_ROWS = 12;

/**
 * When the viewport does not need another page, wait this long between idle
 * background catalog pages so scroll / open-chat traffic can win the gateway.
 */
export const LIST_SCROLL_CATALOG_BACKGROUND_IDLE_MS = 280;

/**
 * Idle warm keeps this many rows ahead of the viewport bottom so the next
 * scroll batches are already cached, without draining the full catalog at top.
 */
export const LIST_SCROLL_CATALOG_BACKGROUND_AHEAD_ROWS =
  LIST_SCROLL_PAGE_SIZE * 3;

/** Prefetch next catalog page one full slice before the loaded tail (swap / generic). */
export const LIST_SCROLL_PREFETCH_LEAD_ROWS = LIST_SCROLL_PAGE_SIZE;
