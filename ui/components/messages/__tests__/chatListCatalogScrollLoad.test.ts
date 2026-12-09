import assert from "node:assert/strict";
import {
  chatListCatalogPhantomRowCount,
  chatListCatalogTailWithinPrefetch,
  resolveChatListVirtualWindow,
} from "../chatListVirtualWindow.js";
import {
  noteChatListPageLoaded,
  resetChatListScrollPagination,
  chatListScrollHasMore,
  takeChatListScrollFetchOffset,
  getChatListLoadedPages,
} from "../../../telegram/chatListScrollPagination.js";
import {
  LIST_SCROLL_CATALOG_TAIL_LEAD_ROWS,
  LIST_SCROLL_PAGE_SIZE,
} from "../../../listScrollPageSize.js";
import { CHAT_LIST_API_PAGE_SIZE } from "../../../hooks/useChatListViewport.js";

assert.equal(CHAT_LIST_API_PAGE_SIZE, 20, "chat list scroll batches must be 20");
assert.equal(LIST_SCROLL_PAGE_SIZE, 20);

resetChatListScrollPagination();
noteChatListPageLoaded(0, 20, 514);
// Silent polls repeat offset=0 — must not advance the scroll cursor.
noteChatListPageLoaded(0, 18, 514);
assert.equal(getChatListLoadedPages(), 1);
assert.equal(takeChatListScrollFetchOffset(), 20);
noteChatListPageLoaded(20, 20, 514);
assert.equal(getChatListLoadedPages(), 2);
assert.equal(takeChatListScrollFetchOffset(), 40);
assert.equal(
  chatListScrollHasMore(),
  true,
  "short final page must still hasMore when loadedThrough < totalCount",
);

resetChatListScrollPagination();
noteChatListPageLoaded(20, 10, 40);
assert.equal(
  chatListScrollHasMore(),
  true,
  "short final page must still hasMore when loadedThrough < totalCount",
);

{
  const phantom = chatListCatalogPhantomRowCount(88, 485);
  assert.ok(
    phantom >= LIST_SCROLL_PAGE_SIZE,
    "partial catalog helper still reports a prefetch runway (UI uses spinner row instead)",
  );
  assert.equal(chatListCatalogPhantomRowCount(485, 485), 0);
}

{
  const row = 55;
  const loadedChats = 20;
  const total = loadedChats + 20;
  const layout = 514;
  const inset = 0;
  const lead = LIST_SCROLL_CATALOG_TAIL_LEAD_ROWS;
  const thresholdY = loadedChats * row - lead * row;
  const nearLoadedTail = chatListCatalogTailWithinPrefetch(
    total,
    loadedChats,
    { scrollY: thresholdY - row, layoutH: layout },
    { rowStridePx: row, contentTopInsetPx: inset },
  );
  assert.equal(
    nearLoadedTail,
    true,
    "viewport bottom within tailLeadRows of last loaded row should prefetch",
  );
  const far = chatListCatalogTailWithinPrefetch(
    total,
    loadedChats,
    { scrollY: 0, layoutH: layout },
    { rowStridePx: row, contentTopInsetPx: inset },
  );
  assert.equal(far, false, "viewport at top should not prefetch tail");
}

{
  const window = resolveChatListVirtualWindow(
    100,
    { scrollY: 4000, layoutH: 514 },
    { rowStridePx: 55, contentTopInsetPx: 0 },
  );
  assert.ok(window.bottomSpacerPx >= 0);
}

console.log("chatListCatalogScrollLoad.test.ts ok");
