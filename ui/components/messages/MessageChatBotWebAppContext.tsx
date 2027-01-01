import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { MessageChatBotWebAppSheet } from "./MessageChatBotWebAppSheet";

export type MessageChatBotWebAppSession = {
  url: string;
  title: string;
  launchId: string | null;
  mode?: "compact" | "fullscreen" | "fullsize" | null;
};

let registeredOpen: ((session: MessageChatBotWebAppSession) => void) | null = null;

/** Open the in-app Mini App sheet from non-React link handlers. */
export function openMessageChatBotWebApp(session: MessageChatBotWebAppSession): boolean {
  if (!registeredOpen) return false;
  registeredOpen(session);
  return true;
}

type MessageChatBotWebAppContextValue = {
  open: (session: MessageChatBotWebAppSession) => void;
  close: () => void;
  session: MessageChatBotWebAppSession | null;
};

const MessageChatBotWebAppContext = createContext<MessageChatBotWebAppContextValue | null>(
  null,
);

export function useMessageChatBotWebApp(): MessageChatBotWebAppContextValue | null {
  return useContext(MessageChatBotWebAppContext);
}

export function MessageChatBotWebAppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<MessageChatBotWebAppSession | null>(null);
  const open = useCallback((next: MessageChatBotWebAppSession) => {
    setSession(next);
  }, []);
  const close = useCallback(() => setSession(null), []);
  useEffect(() => {
    registeredOpen = open;
    return () => {
      if (registeredOpen === open) registeredOpen = null;
    };
  }, [open]);
  const value = useMemo(
    () => ({
      open,
      close,
      session,
    }),
    [close, open, session],
  );
  return (
    <MessageChatBotWebAppContext.Provider value={value}>
      {children}
      <MessageChatBotWebAppSheet session={session} onClose={close} />
    </MessageChatBotWebAppContext.Provider>
  );
}
