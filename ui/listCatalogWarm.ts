/**
 * First-screen → bulk-remainder warm for chat list + coins table.
 * Both remainders start together so lists fill evenly / simultaneously.
 */

type RemainderRunner = () => void;

let chatRemainderRunner: RemainderRunner | null = null;
let jettonsRemainderRunner: RemainderRunner | null = null;
let remainderKickScheduled = false;

export function registerChatListRemainderWarm(runner: RemainderRunner | null): void {
  chatRemainderRunner = runner;
}

export function registerJettonsCatalogRemainderWarm(runner: RemainderRunner | null): void {
  jettonsRemainderRunner = runner;
}

/** Kick both remainder fills on the next microtask (idempotent coalesce). */
export function kickListCatalogRemaindersTogether(): void {
  if (remainderKickScheduled) return;
  remainderKickScheduled = true;
  queueMicrotask(() => {
    remainderKickScheduled = false;
    chatRemainderRunner?.();
    jettonsRemainderRunner?.();
  });
}
