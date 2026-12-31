/**
 * First-screen → bulk-remainder warm for chat list + coins table.
 * Chat-list remainder is gated first so jetton catalog pages do not starve
 * the gateway while the dialog list is still empty / seeding.
 */

type RemainderRunner = () => void;

let chatRemainderRunner: RemainderRunner | null = null;
let jettonsRemainderRunner: RemainderRunner | null = null;
let remainderKickScheduled = false;
/** Set true after the chat list paints its first ordered screen. */
let chatListFirstScreenReady = false;
let pendingJettonsRemainder = false;
const firstScreenReadyWaiters: Array<() => void> = [];

/** Open-chat history may wait this long so TDLib can fill the visible list. */
export const CHAT_LIST_FIRST_SCREEN_HISTORY_WAIT_MS = 20_000;

export function isChatListFirstScreenReadyForCatalogWarm(): boolean {
  return chatListFirstScreenReady;
}

/** Cold-start open-chat history waits so the visible list can fill first. */
export function waitForChatListFirstScreenReadyForCatalogWarm(
  timeoutMs: number,
): Promise<void> {
  if (chatListFirstScreenReady) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    firstScreenReadyWaiters.push(() => {
      clearTimeout(timer);
      finish();
    });
  });
}

export function registerChatListRemainderWarm(runner: RemainderRunner | null): void {
  chatRemainderRunner = runner;
}

export function registerJettonsCatalogRemainderWarm(runner: RemainderRunner | null): void {
  jettonsRemainderRunner = runner;
}

/** Call once the messages chat list first screen is painted. */
export function markChatListFirstScreenReadyForCatalogWarm(): void {
  chatListFirstScreenReady = true;
  if (firstScreenReadyWaiters.length > 0) {
    const waiters = firstScreenReadyWaiters.splice(0, firstScreenReadyWaiters.length);
    for (const waiter of waiters) waiter();
  }
  if (!pendingJettonsRemainder) return;
  pendingJettonsRemainder = false;
  queueMicrotask(() => {
    jettonsRemainderRunner?.();
  });
}

/** Reset when Telegram messages disconnect / bootstrap wipes the list. */
export function resetChatListCatalogWarmGate(): void {
  chatListFirstScreenReady = false;
  pendingJettonsRemainder = false;
  // Keep history waiters: bootstrap resets this gate, and resolving here used to
  // start open-chat history before the visible list filled.
}

/** Kick both remainder fills on the next microtask (idempotent coalesce). */
export function kickListCatalogRemaindersTogether(): void {
  if (remainderKickScheduled) return;
  remainderKickScheduled = true;
  queueMicrotask(() => {
    remainderKickScheduled = false;
    chatRemainderRunner?.();
    if (chatListFirstScreenReady) {
      jettonsRemainderRunner?.();
    } else {
      // Defer coins bulk fill until the chat list can use the network.
      pendingJettonsRemainder = true;
    }
  });
}
