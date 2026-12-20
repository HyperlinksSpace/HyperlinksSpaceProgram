/** Client roster of connected Telegram messenger accounts (multi-account switcher). */

import { Platform } from "react-native";

export const FREE_MESSENGER_ACCOUNT_LIMIT = 5;

export type MessengerAccount = {
  key: string;
  slot: number;
  telegramUserId: number;
  title: string;
  username: string | null;
  avatarUrl: string | null;
  unreadCount: number;
  active: boolean;
};

type StoreState = {
  accounts: MessengerAccount[];
};

const STORAGE_KEY = "hsp_messenger_accounts_v1";
const listeners = new Set<() => void>();
let state: StoreState = { accounts: [] };
let hydrated = false;

function notify(): void {
  for (const listener of listeners) listener();
}

function persist(): void {
  if (Platform.OS !== "web" || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  if (Platform.OS !== "web" || typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as StoreState;
    if (Array.isArray(parsed?.accounts)) {
      state = {
        accounts: parsed.accounts.map((row) => ({
          key: String(row.key),
          slot: Number(row.slot) || 0,
          telegramUserId: Number(row.telegramUserId) || 0,
          title: String(row.title || "Account"),
          username: typeof row.username === "string" ? row.username : null,
          avatarUrl: typeof row.avatarUrl === "string" ? row.avatarUrl : null,
          unreadCount: Number(row.unreadCount) || 0,
          active: Boolean(row.active),
        })),
      };
    }
  } catch {
    /* ignore */
  }
}

export function getMessengerAccounts(): readonly MessengerAccount[] {
  hydrate();
  return state.accounts;
}

export function subscribeMessengerAccounts(listener: () => void): () => void {
  hydrate();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getActiveMessengerAccount(): MessengerAccount | null {
  hydrate();
  return state.accounts.find((a) => a.active) ?? state.accounts[0] ?? null;
}

/**
 * Live profile belongs on `slot` only when that Telegram user is not already
 * parked on a different slot. After add-account / switch the client can still
 * hold the previous user id while the gateway has already advanced slots.
 */
export function liveProfileBelongsToSlot(
  slot: number,
  liveTelegramUserId: number,
  accounts: readonly MessengerAccount[] = getMessengerAccounts(),
): boolean {
  if (!Number.isFinite(liveTelegramUserId) || liveTelegramUserId <= 0) return false;
  const live = accounts.find((account) => account.telegramUserId === liveTelegramUserId);
  if (live && live.slot !== slot) return false;
  return true;
}

export function upsertMessengerAccount(input: {
  slot: number;
  telegramUserId: number;
  title: string;
  username?: string | null;
  avatarUrl?: string | null;
  unreadCount?: number;
  makeActive?: boolean;
}): void {
  hydrate();
  // Roster rows are keyed by messenger slot only. Matching by telegramUserId used
  // to remap the previous account onto the next slot during add-account, so the
  // new login overwrote it and the old entry disappeared from the side menu.
  const key = `slot:${input.slot}`;
  const makeActive = input.makeActive !== false;
  let found = false;
  let changed = false;
  const next = state.accounts.map((row) => {
    if (row.key !== key) {
      if (makeActive && row.active) {
        changed = true;
        return { ...row, active: false };
      }
      return row;
    }
    found = true;
    const identityChanged =
      row.telegramUserId > 0 &&
      input.telegramUserId > 0 &&
      row.telegramUserId !== input.telegramUserId;
    const updated = {
      ...row,
      key,
      slot: input.slot,
      telegramUserId: input.telegramUserId,
      title: input.title.trim() || (identityChanged ? "Account" : row.title),
      username:
        input.username === undefined
          ? row.username
          : input.username?.trim() || null,
      avatarUrl: identityChanged ? (input.avatarUrl ?? null) : (input.avatarUrl ?? row.avatarUrl),
      unreadCount:
        typeof input.unreadCount === "number" ? Math.max(0, Math.floor(input.unreadCount)) : row.unreadCount,
      active: makeActive ? true : row.active,
    };
    if (
      updated.key !== row.key ||
      updated.slot !== row.slot ||
      updated.telegramUserId !== row.telegramUserId ||
      updated.title !== row.title ||
      updated.username !== row.username ||
      updated.avatarUrl !== row.avatarUrl ||
      updated.unreadCount !== row.unreadCount ||
      updated.active !== row.active
    ) {
      changed = true;
    }
    return updated;
  });
  if (!found) {
    changed = true;
    if (makeActive) {
      for (let i = 0; i < next.length; i++) next[i] = { ...next[i]!, active: false };
    }
    next.push({
      key,
      slot: input.slot,
      telegramUserId: input.telegramUserId,
      title: input.title.trim() || "Account",
      username: input.username?.trim() || null,
      avatarUrl: input.avatarUrl ?? null,
      unreadCount:
        typeof input.unreadCount === "number" ? Math.max(0, Math.floor(input.unreadCount)) : 0,
      active: makeActive || next.length === 0,
    });
  }
  if (!changed) return;
  state = { accounts: next };
  persist();
  notify();
}

export function setActiveMessengerAccount(key: string): void {
  hydrate();
  state = {
    accounts: state.accounts.map((row) => ({ ...row, active: row.key === key })),
  };
  persist();
  notify();
}

export function setMessengerAccountUnread(key: string, unreadCount: number): void {
  hydrate();
  const nextCount = Number.isFinite(unreadCount) && unreadCount > 0 ? Math.floor(unreadCount) : 0;
  let changed = false;
  const next = state.accounts.map((row) => {
    if (row.key !== key || row.unreadCount === nextCount) return row;
    changed = true;
    return { ...row, unreadCount: nextCount };
  });
  if (!changed) return;
  state = { accounts: next };
  persist();
  notify();
}

export function removeMessengerAccount(key: string): void {
  hydrate();
  const remaining = state.accounts.filter((row) => row.key !== key);
  if (remaining.length > 0 && !remaining.some((row) => row.active)) {
    remaining[0] = { ...remaining[0]!, active: true };
  }
  state = { accounts: remaining };
  persist();
  notify();
}

export function clearMessengerAccounts(): void {
  hydrate();
  state = { accounts: [] };
  persist();
  notify();
}

export type MessengerAccountIdentity = {
  slot: number;
  telegramUserId: number;
  title: string | null;
  username: string | null;
};

/**
 * Rebuild the roster from gateway slot identities. Duplicate TDLib slots for the
 * same Telegram user collapse to one row. Unread counts stay with that user.
 */
export function reconcileMessengerAccounts(
  identities: readonly MessengerAccountIdentity[],
  activeSlot: number | null,
  liveTelegramUserId: number | null,
): void {
  hydrate();
  const previous = state.accounts;
  const byUser = new Map<number, MessengerAccountIdentity[]>();
  for (const identity of identities) {
    if (!Number.isFinite(identity.telegramUserId) || identity.telegramUserId <= 0) continue;
    if (!Number.isFinite(identity.slot) || identity.slot < 0) continue;
    const list = byUser.get(identity.telegramUserId) ?? [];
    list.push(identity);
    byUser.set(identity.telegramUserId, list);
  }
  if (byUser.size === 0) return;

  const next: MessengerAccount[] = [];
  for (const [telegramUserId, rows] of byUser) {
    const liveMatch =
      liveTelegramUserId === telegramUserId && activeSlot != null
        ? rows.find((row) => row.slot === activeSlot)
        : undefined;
    const chosen =
      liveMatch ??
      [...rows].sort((a, b) => a.slot - b.slot)[0]!;
    const prior =
      previous.find((row) => row.telegramUserId === telegramUserId) ??
      previous.find((row) => row.slot === chosen.slot);
    const title = chosen.title?.trim() || prior?.title || "Account";
    const username = chosen.username?.trim() || prior?.username || null;
    next.push({
      key: `slot:${chosen.slot}`,
      slot: chosen.slot,
      telegramUserId,
      title,
      username,
      avatarUrl:
        prior?.avatarUrl ??
        null,
      unreadCount: prior?.unreadCount ?? 0,
      active:
        (activeSlot != null && chosen.slot === activeSlot) ||
        (liveTelegramUserId != null && liveTelegramUserId === telegramUserId),
    });
  }
  next.sort((a, b) => a.slot - b.slot);
  if (next.length > 0 && !next.some((row) => row.active)) {
    next[0] = { ...next[0]!, active: true };
  }
  const signature = (rows: MessengerAccount[]) =>
    rows
      .map(
        (row) =>
          `${row.key}|${row.slot}|${row.telegramUserId}|${row.title}|${row.username ?? ""}|${row.unreadCount}|${row.active ? 1 : 0}`,
      )
      .join(";");
  if (signature(previous) === signature(next)) return;
  state = { accounts: next };
  persist();
  notify();
}
