/** Open Telegram messenger Settings (Folders, etc.) from outside the side menu. */
type Listener = () => void;

const listeners = new Set<Listener>();

export function subscribeOpenMessengerSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function requestOpenMessengerSettings(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore */
    }
  }
}
