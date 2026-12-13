export type NetworkFetchPriority = "critical" | "high" | "normal";

/** Photos + avatars + emoji share this pool; keep enough slots for scroll fill. */
const MAX_CONCURRENT = 8;
let inFlight = 0;

type Waiter = {
  run: () => void;
  /** Reject the caller's promise when this waiter is dropped from the queue. */
  cancel: (reason: Error) => void;
};

const criticalWaiters: Waiter[] = [];
const highWaiters: Waiter[] = [];
const normalWaiters: Waiter[] = [];

const QUEUE_CLEARED = () =>
  new DOMException("network_fetch_queue_cleared", "AbortError");

function dequeue(): Waiter | undefined {
  return criticalWaiters.shift() ?? highWaiters.shift() ?? normalWaiters.shift();
}

function drainWaiters(): void {
  while (inFlight < MAX_CONCURRENT) {
    const next = dequeue();
    if (!next) break;
    next.run();
  }
}

function cancelWaiters(waiters: Waiter[]): void {
  if (waiters.length === 0) return;
  const reason = QUEUE_CLEARED();
  for (const waiter of waiters) {
    try {
      waiter.cancel(reason);
    } catch {
      /* ignore */
    }
  }
  waiters.length = 0;
}

/**
 * On chat switch, demote non-critical waiters so the newly painted chat can jump
 * ahead of leftover media/avatar/emoji jobs from the previous chat.
 * Already in-flight HTTP requests keep running.
 */
export function demoteQueuedNetworkFetches(): void {
  if (highWaiters.length === 0) return;
  normalWaiters.push(...highWaiters.splice(0, highWaiters.length));
}

/**
 * Drop pending high/normal jobs (e.g. voice dialog just opened). In-flight
 * requests keep running; callers re-queue when their components stay mounted.
 * Dropped waiters reject so shared history loads cannot hang forever.
 */
export function clearQueuedNetworkFetches(): void {
  cancelWaiters(highWaiters);
  cancelWaiters(normalWaiters);
}

/** Drop only normal-priority jobs — keep high/critical for voice roster avatars. */
export function clearQueuedNormalNetworkFetches(): void {
  cancelWaiters(normalWaiters);
}

/** Limit parallel browser fetches; critical > high > normal. */
export function runQueuedNetworkFetch<T>(
  fn: () => Promise<T>,
  options?: { priority?: NetworkFetchPriority; preempt?: boolean },
): Promise<T> {
  const priority = options?.priority ?? "normal";
  const preempt = options?.preempt === true;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settleReject = (reason: Error) => {
      if (settled) return;
      settled = true;
      reject(reason);
    };
    const run = () => {
      inFlight += 1;
      void fn()
        .then(
          (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
          },
          (err) => {
            settleReject(err instanceof Error ? err : new Error(String(err)));
          },
        )
        .finally(() => {
          inFlight -= 1;
          drainWaiters();
        });
    };
    // Open-chat history must not wait behind list avatar/emoji jobs.
    if (priority === "critical" || inFlight < MAX_CONCURRENT) {
      run();
      return;
    }
    const waiter: Waiter = { run, cancel: settleReject };
    if (priority === "critical") {
      // Newest critical (open-chat media) jumps ahead of older critical waiters.
      if (preempt) criticalWaiters.unshift(waiter);
      else criticalWaiters.push(waiter);
    } else if (priority === "high") {
      // Viewport chat-list avatars preempt older high jobs from prior scroll bands.
      if (preempt) highWaiters.unshift(waiter);
      else highWaiters.push(waiter);
    } else {
      normalWaiters.push(waiter);
    }
  });
}
