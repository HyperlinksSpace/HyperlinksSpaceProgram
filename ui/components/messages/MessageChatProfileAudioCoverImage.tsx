import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Image } from "expo-image";
import type { ImageStyle, StyleProp } from "react-native";
import { Platform } from "react-native";
import { getDesktopSessionToken } from "../../../auth/desktopSessionToken";
import { cacheableDisplayUrlFromBlob, revokeDisplayUrlIfObjectUrl } from "../../media/binaryDisplayUrl";
import { getDesktopOAuthBridge, isDesktopAppShell } from "../../appShell";
import { runQueuedNetworkFetch, type NetworkFetchPriority } from "./networkFetchQueue";

function decodeBase64ToArrayBuffer(b64: string): ArrayBuffer {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function needsAuthenticatedFetch(uri: string): boolean {
  return uri.includes("/api/telegram-messages-profile-audio-cover");
}

const coverBlobCache = new Map<string, string>();
const coverFailedUrls = new Set<string>();
const coverFailedAtMs = new Map<string, number>();
const COVER_FAIL_TTL_MS = 45_000;
const inflightCoverFetches = new Map<string, Promise<string | null>>();
const coverCacheListeners = new Set<() => void>();
let coverCacheRevision = 0;

function notifyCoverCacheListeners(): void {
  coverCacheRevision += 1;
  for (const listener of coverCacheListeners) {
    listener();
  }
}

function subscribeCoverCache(listener: () => void): () => void {
  coverCacheListeners.add(listener);
  return () => {
    coverCacheListeners.delete(listener);
  };
}

function getCoverCacheRevision(): number {
  return coverCacheRevision;
}

function readCachedDisplayUri(uri: string): string | null {
  if (!needsAuthenticatedFetch(uri)) return uri;
  const cached = coverBlobCache.get(uri);
  if (cached && isDesktopAppShell() && cached.startsWith("blob:")) {
    revokeDisplayUrlIfObjectUrl(cached);
    coverBlobCache.delete(uri);
    return null;
  }
  return cached ?? null;
}

function enqueueCoverFetch(
  uri: string,
  priority: NetworkFetchPriority,
): Promise<string | null> {
  const cached = readCachedDisplayUri(uri);
  if (cached) return Promise.resolve(cached);
  if (isMessageChatProfileAudioCoverFetchFailed(uri)) return Promise.resolve(null);

  const existing = inflightCoverFetches.get(uri);
  if (existing) return existing;

  const promise = runQueuedNetworkFetch(() => fetchCoverBlobOnce(uri), { priority }).finally(() => {
    inflightCoverFetches.delete(uri);
  });
  inflightCoverFetches.set(uri, promise);
  return promise;
}

export function prefetchMessageChatProfileAudioCover(
  uri: string,
  options?: { priority?: NetworkFetchPriority },
): void {
  if (!uri || isMessageChatProfileAudioCoverFetchFailed(uri)) return;
  if (readCachedDisplayUri(uri)) return;
  void enqueueCoverFetch(uri, options?.priority ?? "normal").catch(() => {
    /* row onError handles visible failures */
  });
}

export function isMessageChatProfileAudioCoverFetchFailed(uri: string): boolean {
  if (!coverFailedUrls.has(uri)) return false;
  const at = coverFailedAtMs.get(uri) ?? 0;
  if (Date.now() - at > COVER_FAIL_TTL_MS) {
    coverFailedUrls.delete(uri);
    coverFailedAtMs.delete(uri);
    return false;
  }
  return true;
}

async function fetchCoverBlobOnce(uri: string): Promise<string | null> {
  if (!needsAuthenticatedFetch(uri)) return uri;
  if (coverFailedUrls.has(uri)) return null;
  const cached = coverBlobCache.get(uri);
  if (cached) return cached;

  const bridge = getDesktopOAuthBridge();
  if (isDesktopAppShell() && bridge?.fetchProgramApi) {
    const token = getDesktopSessionToken();
    const result = await bridge.fetchProgramApi(uri, {
      method: "GET",
      bearerToken: token ?? undefined,
      responseType: "arrayBuffer",
      timeoutMs: 60_000,
    });
    if (!result.ok) return null;
    if (result.status < 200 || result.status >= 300) {
      if (result.status === 404 || result.status === 403) {
        coverFailedUrls.add(uri);
        coverFailedAtMs.set(uri, Date.now());
      }
      return null;
    }
    const b64 = "bodyBase64" in result ? result.bodyBase64 : null;
    if (!b64) return null;
    const buffer = decodeBase64ToArrayBuffer(b64);
    const mime =
      ("contentType" in result ? result.contentType : null)?.split(";")[0]?.trim() ||
      "image/jpeg";
    const raw = new Blob([buffer], { type: mime });
    const displayUrl = await cacheableDisplayUrlFromBlob(raw, mime);
    coverBlobCache.set(uri, displayUrl);
    notifyCoverCacheListeners();
    return displayUrl;
  }

  const response = await fetch(uri, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 404 || response.status === 403) {
      coverFailedUrls.add(uri);
      coverFailedAtMs.set(uri, Date.now());
    }
    return null;
  }
  const blob = await response.blob();
  const mime = (response.headers.get("content-type") || "").split(";")[0].trim();
  const displayUrl = await cacheableDisplayUrlFromBlob(blob, mime || "image/jpeg");
  coverBlobCache.set(uri, displayUrl);
  notifyCoverCacheListeners();
  return displayUrl;
}

type Props = {
  uri: string;
  /** Instant low-res preview (e.g. minithumbnail) shown until `uri` loads. */
  placeholderUri?: string | null;
  sizePx: number;
  style?: StyleProp<ImageStyle>;
  loadEnabled?: boolean;
  fetchPriority?: NetworkFetchPriority;
  onLoad?: () => void;
  onError?: (error?: unknown) => void;
};

/** Profile playlist covers; API proxy URLs require session cookies on web. */
export function MessageChatProfileAudioCoverImage({
  uri,
  placeholderUri = null,
  sizePx,
  style,
  loadEnabled = true,
  fetchPriority = "normal",
  onLoad,
  onError,
}: Props) {
  const cacheRevision = useSyncExternalStore(
    subscribeCoverCache,
    getCoverCacheRevision,
    getCoverCacheRevision,
  );
  const [displayUri, setDisplayUri] = useState<string | null>(() => {
    const cached = readCachedDisplayUri(uri);
    if (cached) return cached;
    if (placeholderUri && !needsAuthenticatedFetch(placeholderUri)) return placeholderUri;
    return null;
  });
  const [sharpReady, setSharpReady] = useState(() => Boolean(readCachedDisplayUri(uri)));
  const onLoadRef = useRef(onLoad);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onLoadRef.current = onLoad;
    onErrorRef.current = onError;
  }, [onLoad, onError]);

  useEffect(() => {
    const cached = readCachedDisplayUri(uri);
    if (cached) {
      setDisplayUri(cached);
      setSharpReady(true);
      return;
    }
    if (placeholderUri && !needsAuthenticatedFetch(placeholderUri)) {
      setDisplayUri(placeholderUri);
      setSharpReady(false);
      return;
    }
    setDisplayUri(null);
    setSharpReady(false);
  }, [uri, placeholderUri, cacheRevision]);

  useEffect(() => {
    if (!loadEnabled) return;
    if (isMessageChatProfileAudioCoverFetchFailed(uri)) return;

    const cached = readCachedDisplayUri(uri);
    if (cached) {
      setDisplayUri(cached);
      setSharpReady(true);
      return;
    }

    let cancelled = false;

    // Shared queue + inflight map: play/scroll remounts join the same promise
    // instead of cancelling or duplicating the cover download.
    void enqueueCoverFetch(uri, fetchPriority).then((next) => {
      if (cancelled) return;
      if (next) {
        setDisplayUri(next);
        setSharpReady(true);
      } else if (!placeholderUri) {
        onErrorRef.current?.(new Error("cover_unavailable"));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [uri, placeholderUri, loadEnabled, fetchPriority]);

  if (!displayUri) return null;

  return (
    <Image
      source={{ uri: displayUri }}
      accessibilityIgnoresInvertColors
      onLoad={() => {
        if (sharpReady || !needsAuthenticatedFetch(uri)) onLoadRef.current?.();
      }}
      onError={(event) => onErrorRef.current?.(event.error ?? "unknown_cover_error")}
      style={[
        { width: sizePx, height: sizePx, borderRadius: 0 },
        Platform.OS === "web"
          ? ({ display: "block", objectFit: "cover" } as const)
          : null,
        style,
      ]}
      {...(Platform.OS === "web"
        ? ({ fetchpriority: fetchPriority === "critical" || fetchPriority === "high" ? "high" : "auto" } as object)
        : {})}
    />
  );
}
