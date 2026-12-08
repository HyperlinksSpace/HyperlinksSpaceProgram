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

export function registerChatListRemainderWarm(runner: RemainderRunner | null): void {
  chatRemainderRunner = runner;
}

export function registerJettonsCatalogRemainderWarm(runner: RemainderRunner | null): void {
  jettonsRemainderRunner = runner;
}

/** Call once the messages chat list first screen is painted. */
export function markChatListFirstScreenReadyForCatalogWarm(): void {
  chatListFirstScreenReady = true;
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
