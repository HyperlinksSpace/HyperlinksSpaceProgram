/**
 * Live chat-list update health for the footer shield.
 * Shield = last successful list fetch / SSE is recent.
 * Spinner = offline, failed polls, or updates gone stale.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Native / stream-down polls every {@link MESSAGES_POLL_FAST_MS}=2s. */
const POLL_STALE_MS = 8_000;
/** Stream-healthy metronome is 60s; allow one missed fallback poll. */
const STREAM_STALE_MS = 75_000;
const FAIL_GRACE_MS = 4_000;

let connected = false;
let streamHealthy = false;
let browserOnline = true;
let lastOkAt = 0;
let lastFailAt = 0;
let onlineBound = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function readBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

function bindOnlineListeners(): void {
  if (onlineBound || typeof window === "undefined") return;
  onlineBound = true;
  browserOnline = readBrowserOnline();
  window.addEventListener("online", () => {
    browserOnline = true;
    emit();
  });
  window.addEventListener("offline", () => {
    browserOnline = false;
    emit();
  });
}

export function setChatListLiveUpdatesActive(next: boolean): void {
  bindOnlineListeners();
  if (connected === next) return;
  connected = next;
  if (!next) {
    lastOkAt = 0;
    lastFailAt = 0;
    streamHealthy = false;
  }
  emit();
}

export function setChatListLiveStreamHealthy(healthy: boolean): void {
  if (streamHealthy === healthy) return;
  streamHealthy = healthy;
  emit();
}

export function markChatListLiveFetchOk(): void {
  lastOkAt = Date.now();
  lastFailAt = 0;
  emit();
}

export function markChatListLiveFetchFailed(): void {
  lastFailAt = Date.now();
  emit();
}

export function isChatListLiveUpdateStalled(): boolean {
  if (!connected) return false;
  bindOnlineListeners();
  if (!browserOnline || !readBrowserOnline()) return true;
  const now = Date.now();
  if (lastOkAt <= 0) return true;
  if (lastFailAt > lastOkAt && now - lastOkAt >= FAIL_GRACE_MS) return true;
  const staleMs = streamHealthy ? STREAM_STALE_MS : POLL_STALE_MS;
  return now - lastOkAt > staleMs;
}

export function subscribeChatListLiveUpdateHealth(listener: Listener): () => void {
  bindOnlineListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
