import {
  CHART_MAX_RETRIES,
  CHART_RATE_LIMIT_MS,
  SWAP_COFFEE_TOKENS_API_BASE,
  SWAP_MAX_TIME_RANGE_DAYS,
  SWAP_OHLCV_MAX_LIMIT,
  SWAP_RESOLUTION_TO_OHLCV,
  TON_JETTON_ADDRESS,
  type SwapChartResolution,
} from "./swapChartConstants";
import type { SwapChartPoint } from "./swapChartFormat";
import { swapChartError, swapChartLog, swapChartWarn } from "./swapChartDebug";
import { swapCoffeeFetch } from "./swapCoffeeFetch";

export type SwapMarketStats = {
  priceUsd: number | null;
  mcap: number | null;
  fdmc: number | null;
  volume24h: number | null;
  priceChange5m: number | null;
  priceChange1h: number | null;
  priceChange6h: number | null;
  priceChange24h: number | null;
};

export type NormalizedChartSeries = {
  points: SwapChartPoint[];
  normalized: number[];
  minPrice: number;
  maxPrice: number;
  firstTimestamp: Date | null;
  lastTimestamp: Date | null;
};

let lastChartApiCallMs = 0;

let mainChartFetchDepth = 0;
let onMainChartFetchIdle: (() => void) | null = null;

/** Pause currency-table sparklines while the swap panel main chart is fetching. */
export function beginMainChartFetch(): void {
  mainChartFetchDepth += 1;
}

export function endMainChartFetch(): void {
  mainChartFetchDepth = Math.max(0, mainChartFetchDepth - 1);
  if (mainChartFetchDepth === 0) onMainChartFetchIdle?.();
}

export function isMainChartFetchActive(): boolean {
  return mainChartFetchDepth > 0;
}

export function setOnMainChartFetchIdle(listener: (() => void) | null): void {
  onMainChartFetchIdle = listener;
}

async function respectChartRateLimit(): Promise<void> {
  const elapsed = Date.now() - lastChartApiCallMs;
  if (elapsed < CHART_RATE_LIMIT_MS) {
    await new Promise((r) => setTimeout(r, CHART_RATE_LIMIT_MS - elapsed));
  }
  lastChartApiCallMs = Date.now();
}

function getTimeRange(resolution: SwapChartResolution): { from: string; to: string } {
  const now = new Date();
  const maxDays = SWAP_MAX_TIME_RANGE_DAYS[resolution] ?? 30;
  const from = new Date(now.getTime() - maxDays * 24 * 60 * 60 * 1000);
  return {
    from: from.toISOString(),
    to: now.toISOString(),
  };
}

function parseChartPoints(raw: unknown): SwapChartPoint[] {
  if (!raw || typeof raw !== "object") {
    swapChartWarn("parse_empty_raw", { rawType: typeof raw });
    return [];
  }
  const envelope = raw as Record<string, unknown>;
  if ("error" in envelope && !("candles" in envelope)) {
    swapChartWarn("parse_api_error_envelope", {
      error: envelope.error,
    });
    return [];
  }
  const candles = envelope.candles;
  if (!Array.isArray(candles)) {
    swapChartWarn("parse_no_candles_array", { keys: Object.keys(envelope) });
    return [];
  }

  const out: SwapChartPoint[] = [];
  let skipped = 0;
  for (const candle of candles) {
    if (!candle || typeof candle !== "object") {
      skipped += 1;
      continue;
    }
    const timeStr = (candle as { time?: unknown }).time;
    const closeRaw = (candle as { close?: unknown }).close;
    if (typeof timeStr !== "string") {
      skipped += 1;
      continue;
    }
    const price = typeof closeRaw === "number" ? closeRaw : Number(closeRaw);
    if (!Number.isFinite(price)) {
      skipped += 1;
      continue;
    }

    const timestamp = new Date(timeStr);
    if (Number.isNaN(timestamp.getTime())) {
      skipped += 1;
      continue;
    }

    out.push({ price, timestamp });
  }

  out.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  swapChartLog("parse_done", {
    rawCount: candles.length,
    parsedCount: out.length,
    skipped,
    sampleFirst: out[0]
      ? { price: out[0].price, time: out[0].timestamp.toISOString() }
      : null,
    sampleLast: out[out.length - 1]
      ? {
          price: out[out.length - 1]!.price,
          time: out[out.length - 1]!.timestamp.toISOString(),
        }
      : null,
  });

  return out;
}

function mergeChartPoints(older: SwapChartPoint[], newer: SwapChartPoint[]): SwapChartPoint[] {
  const byTime = new Map<number, SwapChartPoint>();
  for (const point of older) byTime.set(point.timestamp.getTime(), point);
  for (const point of newer) byTime.set(point.timestamp.getTime(), point);
  return Array.from(byTime.values()).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}

function buildOhlcvChartUrl(
  address: string,
  resolution: SwapChartResolution,
  from: string,
  before?: string,
): string {
  const spec = SWAP_RESOLUTION_TO_OHLCV[resolution];
  const url = new URL(
    `${SWAP_COFFEE_TOKENS_API_BASE.replace(/\/$/, "")}/api/v3/jettons/${encodeURIComponent(address)}/ohlcv-chart`,
  );
  url.searchParams.set("interval", spec.interval);
  url.searchParams.set("from", from);
  url.searchParams.set("limit", String(spec.limit));
  url.searchParams.set("currency", "usd");
  if (before) url.searchParams.set("before", before);
  return url.toString();
}

function isNoOhlcvBody(bodyPreview: string): boolean {
  return /no ohlcv data available/i.test(bodyPreview);
}

export function normalizeChartSeries(points: SwapChartPoint[]): NormalizedChartSeries | null {
  if (points.length === 0) return null;

  const prices = points.map((p) => p.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const range = maxPrice - minPrice;

  const normalized =
    range > 0
      ? prices.map((price) => (price - minPrice) / range)
      : prices.map(() => 0.5);

  return {
    points,
    normalized,
    minPrice,
    maxPrice,
    firstTimestamp: points[0]?.timestamp ?? null,
    lastTimestamp: points[points.length - 1]?.timestamp ?? null,
  };
}

export async function fetchJettonChartSeries(
  jettonAddress: string,
  resolution: SwapChartResolution,
  opts?: { respectGlobalRateLimit?: boolean },
): Promise<{ ok: true; series: NormalizedChartSeries } | { ok: false; error: string; retryable: boolean }> {
  if (opts?.respectGlobalRateLimit !== false) {
    await respectChartRateLimit();
  }

  const address = jettonAddress.trim();
  if (!address) {
    return { ok: false, error: "Missing jetton address", retryable: false };
  }

  const timeRange = getTimeRange(resolution);
  const firstUrl = buildOhlcvChartUrl(address, resolution, timeRange.from);

  swapChartLog("fetch_start", {
    jettonAddress: address,
    resolution,
    url: firstUrl,
    from: timeRange.from,
    to: timeRange.to,
  });

  const fetchPage = async (
    url: string,
  ): Promise<
    | { ok: true; points: SwapChartPoint[] }
    | { ok: false; error: string; retryable: boolean }
  > => {
    const startedAt = Date.now();
    const response = await swapCoffeeFetch(url);
    const elapsedMs = Date.now() - startedAt;

    swapChartLog("fetch_response", {
      jettonAddress: address,
      status: response.status,
      ok: response.ok,
      elapsedMs,
      url,
    });

    if (response.status === 429) {
      return { ok: false, error: "Rate limit exceeded. Retrying…", retryable: true };
    }
    if (!response.ok) {
      let bodyPreview = "";
      try {
        bodyPreview = (await response.text()).slice(0, 240);
      } catch {
        bodyPreview = "(unreadable body)";
      }
      swapChartWarn("fetch_http_error", {
        jettonAddress: address,
        status: response.status,
        bodyPreview,
      });
      if (response.status === 400 && isNoOhlcvBody(bodyPreview)) {
        return { ok: false, error: "No price data available", retryable: false };
      }
      return {
        ok: false,
        error: `Failed to load chart (${response.status})`,
        retryable: response.status >= 500,
      };
    }

    const data = await response.json();
    swapChartLog("fetch_json", {
      jettonAddress: address,
      topLevelKeys: data && typeof data === "object" ? Object.keys(data as object) : [],
    });

    return { ok: true, points: parseChartPoints(data) };
  };

  try {
    const firstPage = await fetchPage(firstUrl);
    if (!firstPage.ok) return firstPage;

    let parsed = firstPage.points;
    const fromMs = new Date(timeRange.from).getTime();
    const spec = SWAP_RESOLUTION_TO_OHLCV[resolution];
    const needsOlderPage =
      spec.interval === "1m" &&
      parsed.length >= SWAP_OHLCV_MAX_LIMIT &&
      parsed[0] != null &&
      parsed[0].timestamp.getTime() > fromMs;

    if (needsOlderPage && parsed[0]) {
      if (opts?.respectGlobalRateLimit !== false) {
        await respectChartRateLimit();
      }
      const olderUrl = buildOhlcvChartUrl(
        address,
        resolution,
        timeRange.from,
        parsed[0].timestamp.toISOString(),
      );
      swapChartLog("fetch_older_page", {
        jettonAddress: address,
        url: olderUrl,
        before: parsed[0].timestamp.toISOString(),
      });
      const olderPage = await fetchPage(olderUrl);
      if (olderPage.ok && olderPage.points.length > 0) {
        parsed = mergeChartPoints(olderPage.points, parsed);
      }
    }

    if (parsed.length === 0) {
      swapChartWarn("fetch_no_parsed_points", { jettonAddress: address });
      return { ok: false, error: "No price data available", retryable: false };
    }

    const series = normalizeChartSeries(parsed);
    if (!series) {
      swapChartWarn("fetch_normalize_failed", { jettonAddress: address });
      return { ok: false, error: "No price data available", retryable: false };
    }

    swapChartLog("fetch_success", {
      jettonAddress: address,
      pointCount: series.points.length,
      minPrice: series.minPrice,
      maxPrice: series.maxPrice,
      firstTs: series.firstTimestamp?.toISOString() ?? null,
      lastTs: series.lastTimestamp?.toISOString() ?? null,
    });

    return { ok: true, series };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    swapChartError("fetch_exception", {
      jettonAddress: address,
      message,
      name: e instanceof Error ? e.name : "unknown",
    });
    return { ok: false, error: `Network error: ${message}`, retryable: true };
  }
}

export async function fetchSwapChartSeries(
  resolution: SwapChartResolution,
  jettonAddress: string = TON_JETTON_ADDRESS,
): Promise<{ ok: true; series: NormalizedChartSeries } | { ok: false; error: string; retryable: boolean }> {
  return fetchJettonChartSeries(jettonAddress, resolution);
}

export async function fetchSwapMarketStats(
  jettonAddress: string = TON_JETTON_ADDRESS,
): Promise<SwapMarketStats> {
  const empty: SwapMarketStats = {
    priceUsd: null,
    mcap: null,
    fdmc: null,
    volume24h: null,
    priceChange5m: null,
    priceChange1h: null,
    priceChange6h: null,
    priceChange24h: null,
  };

  const address = jettonAddress.trim() || TON_JETTON_ADDRESS;

  try {
    // Tokens API v3 jetton-by-address is broken (400); v2 address lookup is current.
    const url = `${SWAP_COFFEE_TOKENS_API_BASE.replace(/\/$/, "")}/api/v2/tokens/address/${encodeURIComponent(address)}`;
    swapChartLog("market_stats_start", { url, jettonAddress: address });
    const response = await swapCoffeeFetch(url);
    swapChartLog("market_stats_response", {
      status: response.status,
      ok: response.ok,
      jettonAddress: address,
    });
    if (!response.ok) return empty;

    const data = await response.json();
    if (!data || typeof data !== "object") return empty;

    const token = data as Record<string, unknown>;
    // Prefer nested market_stats when present (legacy v3 shape); else flat v2 fields.
    const nested =
      token.market_stats && typeof token.market_stats === "object"
        ? (token.market_stats as Record<string, unknown>)
        : null;
    const m = nested ?? token;
    const num = (k: string) => {
      const v = m[k];
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    };

    const stats = {
      priceUsd: num("price_usd"),
      mcap: num("mcap"),
      fdmc: num("fdmc"),
      volume24h: num("volume_usd_24h"),
      priceChange5m: num("price_change_5m"),
      priceChange1h: num("price_change_1h"),
      priceChange6h: num("price_change_6h"),
      priceChange24h: num("price_change_24h"),
      // v2 exposes TVL as `tvl` (no separate 24h volume / mcap on this endpoint).
    };
    swapChartLog("market_stats_success", { ...stats, jettonAddress: address });
    return stats;
  } catch (e) {
    swapChartWarn("market_stats_exception", {
      jettonAddress: address,
      message: e instanceof Error ? e.message : String(e),
    });
    return empty;
  }
}

export function chartRetryDelayMs(attempt: number): number {
  return 2 ** Math.max(0, attempt - 1) * 1000;
}

export function chartMaxRetries(): number {
  return CHART_MAX_RETRIES;
}
