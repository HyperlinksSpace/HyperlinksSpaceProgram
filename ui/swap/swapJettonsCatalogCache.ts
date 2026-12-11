import {
  kickListCatalogRemaindersTogether,
  registerJettonsCatalogRemainderWarm,
} from "../listCatalogWarm";
import { logPageDisplay } from "../pageDisplayLog";
import { fetchSwapJettonsPage, resetSwapJettonsCatalogQuery } from "./fetchSwapJettons";
import type { SwapJetton } from "./swapJettonsTypes";

const MAX_PAGES = 100;
const UI_FLUSH_INTERVAL_MS = 350;
const CACHE_TTL_MS = 5 * 60 * 1000;

type CatalogSnapshot = {
  jettons: readonly SwapJetton[];
  isLoading: boolean;
  isFetchingMore: boolean;
  hasMore: boolean;
  error: string | null;
  loadedPages: number;
};

type Listener = () => void;

let jettons: SwapJetton[] = [];
let seenAddresses = new Set<string>();
let nextPage = 1;
let hasMore = true;
let isLoading = false;
let isFetchingMore = false;
let error: string | null = null;
let lastFetchTime = 0;
let loadPromise: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingFlush = false;
let loadGeneration = 0;

let snapshot: CatalogSnapshot = {
  jettons: [],
  isLoading: false,
  isFetchingMore: false,
  hasMore: true,
  error: null,
  loadedPages: 0,
};

const listeners = new Set<Listener>();

function rebuildSnapshot(): void {
  snapshot = {
    jettons: jettons.slice(),
    isLoading,
    isFetchingMore,
    hasMore,
    error,
    loadedPages: Math.max(0, nextPage - 1),
  };
}

function dedupeAppend(batch: SwapJetton[]): void {
  upsertJettonsBatch(batch);
}

/** Merge batch into catalog so market-cap / price stats can re-rank existing rows. */
function upsertJettonsBatch(batch: SwapJetton[]): void {
  for (const jetton of batch) {
    const key = jetton.address?.toLowerCase();
    if (!key) continue;
    const index = jettons.findIndex((existing) => existing.address?.toLowerCase() === key);
    if (index >= 0) {
      jettons[index] = jetton;
    } else {
      seenAddresses.add(key);
      jettons.push(jetton);
    }
  }
}

const MAX_RANKING_REFRESH_PAGES = 8;
let rankingRefreshPromise: Promise<void> | null = null;

async function refreshLoadedCatalogRankings(): Promise<void> {
  if (jettons.length === 0) return;
  const generation = loadGeneration;
  const loadedPages = Math.max(1, nextPage - 1);
  const pages = Math.min(loadedPages, MAX_RANKING_REFRESH_PAGES);
  for (let page = 1; page <= pages; page += 1) {
    if (generation !== loadGeneration) return;
    const { items } = await fetchPage(page);
    if (items.length === 0) continue;
    upsertJettonsBatch(items);
    scheduleFlush();
  }
  flushNow();
}

function scheduleRankingRefresh(): void {
  if (rankingRefreshPromise) return;
  rankingRefreshPromise = refreshLoadedCatalogRankings()
    .catch(() => {
      /* keep cached rows */
    })
    .finally(() => {
      rankingRefreshPromise = null;
    });
}

function notifyListeners(): void {
  rebuildSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function scheduleFlush(): void {
  pendingFlush = true;
  if (flushTimer != null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!pendingFlush) return;
    pendingFlush = false;
    notifyListeners();
  }, UI_FLUSH_INTERVAL_MS);
}

function flushNow(): void {
  if (flushTimer != null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingFlush = false;
  notifyListeners();
}

function isCacheFresh(): boolean {
  return jettons.length > 0 && Date.now() - lastFetchTime < CACHE_TTL_MS;
}

function getSnapshot(): CatalogSnapshot {
  return snapshot;
}

async function fetchPage(page: number): Promise<{ items: SwapJetton[]; hasMore: boolean }> {
  return fetchSwapJettonsPage(page);
}

type CatalogLoadMode = "first_screen" | "remainder" | "scroll_page";

async function runCatalogLoad(mode: CatalogLoadMode = "first_screen"): Promise<void> {
  const generation = loadGeneration;
  const started = Date.now();
  const fromScroll = mode === "scroll_page";
  logPageDisplay("swap_jettons_catalog_start", {
    fromScroll,
    mode,
    alreadyLoaded: jettons.length,
    nextPage,
    hasMore,
  });

  if (jettons.length === 0) {
    isLoading = true;
    error = null;
    flushNow();
  } else if (hasMore) {
    isFetchingMore = true;
    scheduleFlush();
  }

  try {
    let fetchedAnyPage = false;
    while (hasMore && nextPage <= MAX_PAGES) {
      if (generation !== loadGeneration) return;

      const page = nextPage;
      const { items, hasMore: pageHasMore } = await fetchPage(page);
      if (generation !== loadGeneration) return;

      if (items.length === 0) {
        hasMore = false;
        break;
      }

      fetchedAnyPage = true;
      dedupeAppend(items);
      nextPage = page + 1;
      hasMore = pageHasMore;
      lastFetchTime = Date.now();

      if (page === 1) {
        isLoading = false;
        flushNow();
        logPageDisplay("swap_jettons_catalog_first_page", {
          pageItems: items.length,
          total: jettons.length,
          elapsedMs: Date.now() - started,
        });
        // First screen only — remainder starts with the chat-list bulk fill.
        if (mode === "first_screen" && hasMore) {
          kickListCatalogRemaindersTogether();
          break;
        }
      } else {
        scheduleFlush();
      }

      if (!hasMore) break;
      // One page for scroll near-end; remainder mode drains the catalog.
      if (mode === "scroll_page") break;
    }
    // Cap reached while the API still advertises more pages — stop or remainder
    // warm + ranking refresh loop pages 1–8 forever (starves chat-list paging).
    if (hasMore && nextPage > MAX_PAGES) {
      hasMore = false;
    }
    // Refresh rankings once after a fill finishes — not after every page (that
    // re-fetched pages 1–8 repeatedly and resized swap table columns).
    if (mode !== "first_screen" && fetchedAnyPage && jettons.length > 0) {
      scheduleRankingRefresh();
    }
    logPageDisplay("swap_jettons_catalog_done", {
      fromScroll,
      mode,
      total: jettons.length,
      loadedPages: Math.max(0, nextPage - 1),
      hasMore,
      elapsedMs: Date.now() - started,
    });
  } catch (err) {
    if (generation !== loadGeneration) return;
    error = err instanceof Error ? err.message : "Failed to load tokens";
    // Stop infinite scroll retries on a hard empty-catalog failure (e.g. upstream 400).
    if (jettons.length === 0) {
      hasMore = false;
    }
    logPageDisplay("swap_jettons_catalog_error", {
      fromScroll,
      mode,
      total: jettons.length,
      message: error,
      elapsedMs: Date.now() - started,
      // Keep showing rows already received; only treat as hard empty-state when nothing loaded.
      soft: jettons.length > 0,
    });
    // Partial catalog is usable — don't leave a sticky error after later page failures.
    if (jettons.length > 0) {
      error = null;
    }
    flushNow();
  } finally {
    if (generation !== loadGeneration) return;
    isLoading = false;
    isFetchingMore = false;
    flushNow();
  }
}

function resetCatalog(): void {
  loadGeneration += 1;
  resetSwapJettonsCatalogQuery();
  jettons = [];
  seenAddresses = new Set();
  nextPage = 1;
  hasMore = true;
  isLoading = false;
  isFetchingMore = false;
  error = null;
  pendingFlush = false;
  rebuildSnapshot();
  if (flushTimer != null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

export function subscribeSwapJettonsCatalog(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSwapJettonsCatalogSnapshot(): CatalogSnapshot {
  return getSnapshot();
}

/** Fill remaining jetton pages into cache (paired with chat-list bulk remainder). */
export function ensureSwapJettonsCatalogRemainder(): void {
  if (!hasMore || error) return;
  if (jettons.length === 0) return;
  if (nextPage > MAX_PAGES) {
    hasMore = false;
    return;
  }

  if (loadPromise) {
    void loadPromise.then(() => {
      if (
        hasMore &&
        !error &&
        !loadPromise &&
        jettons.length > 0 &&
        nextPage <= MAX_PAGES
      ) {
        loadPromise = runCatalogLoad("remainder").finally(() => {
          loadPromise = null;
        });
      }
    });
    return;
  }

  loadPromise = runCatalogLoad("remainder").finally(() => {
    loadPromise = null;
  });
}

registerJettonsCatalogRemainderWarm(() => {
  ensureSwapJettonsCatalogRemainder();
});

/** First catalog page; remainder fills with chat-list bulk via listCatalogWarm. */
export function ensureSwapJettonsCatalogLoading(): void {
  if (hasMore && nextPage > MAX_PAGES) {
    hasMore = false;
  }
  if (isCacheFresh() && !hasMore) {
    scheduleRankingRefresh();
    return;
  }
  if (isCacheFresh() && hasMore) {
    // Remainder only — do not ranking-refresh here; that re-fetched pages 1–8
    // on every warm kick after the 100-page cap while hasMore stayed true.
    kickListCatalogRemaindersTogether();
    return;
  }
  if (loadPromise) return;
  // Empty + sticky error means upstream failed hard; do not spin reset→retry loops.
  if (jettons.length === 0 && error && !hasMore) return;

  if (jettons.length === 0) {
    resetCatalog();
  } else if (!hasMore) {
    return;
  } else {
    // Already have first screen — fill remainder with chats.
    kickListCatalogRemaindersTogether();
    return;
  }

  loadPromise = runCatalogLoad("first_screen").finally(() => {
    loadPromise = null;
  });
}

/** Called when the virtualized list nears the end — fetch the next page promptly. */
export function requestSwapJettonsNextPage(): void {
  if (!hasMore || isLoading || error) return;
  if (loadPromise) {
    void loadPromise.then(() => {
      if (hasMore && !isLoading && !error && !loadPromise) {
        loadPromise = runCatalogLoad("scroll_page").finally(() => {
          loadPromise = null;
        });
      }
    });
    return;
  }
  loadPromise = runCatalogLoad("scroll_page").finally(() => {
    loadPromise = null;
  });
}

export function invalidateSwapJettonsCatalog(): void {
  resetCatalog();
  flushNow();
}

export function findSwapJettonByAddress(address: string): SwapJetton | null {
  const key = address.trim().toLowerCase();
  if (!key) return null;
  return jettons.find((j) => j.address?.toLowerCase() === key) ?? null;
}
