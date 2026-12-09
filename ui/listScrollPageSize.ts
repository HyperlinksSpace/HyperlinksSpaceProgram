/**
 * Shared scroll/catalog page size for Messages chat list and Swap currency table.
 * Chat list batches are 20 (see CHAT_LIST_API_PAGE_SIZE); swap keeps the same
 * slice so near-bottom prefetch math stays consistent.
 */
export const LIST_SCROLL_PAGE_SIZE = 20;

/**
 * Start the next chat-list catalog GET when the viewport reaches this many rows
 * before the loaded tail / spinner row. Keep small so the spinner at 21/41/…
 * is visible before the next page lands.
 */
export const LIST_SCROLL_CATALOG_TAIL_LEAD_ROWS = 1;

/** Prefetch next catalog page one full slice before the loaded tail (swap / generic). */
export const LIST_SCROLL_PREFETCH_LEAD_ROWS = LIST_SCROLL_PAGE_SIZE;
