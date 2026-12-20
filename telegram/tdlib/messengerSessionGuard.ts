/** Tracks which TDLib client currently owns a user's live messenger session. */

import type { Client } from "tdl";

const activeClients = new Map<string, Client>();

export function setActiveMessengerClient(telegramUsername: string, client: Client | null): void {
  if (!client) {
    activeClients.delete(telegramUsername);
    return;
  }
  activeClients.set(telegramUsername, client);
}

export function clearActiveMessengerClient(telegramUsername: string, client?: Client | null): void {
  const current = activeClients.get(telegramUsername);
  if (!current) return;
  if (client && current !== client) return;
  activeClients.delete(telegramUsername);
}

/** False when this client was parked by an account switch and must not write chat caches. */
export function isActiveMessengerClient(telegramUsername: string, client: Client | null | undefined): boolean {
  if (!client) return false;
  return activeClients.get(telegramUsername) === client;
}
