import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/** Built-in chat-list folder ids (Telegram-style strip above search). */
export type ChatListFolderId = "work" | "all" | "unread" | "voice" | "bots" | "channels";

export const CHAT_LIST_FOLDER_ORDER: readonly ChatListFolderId[] = [
  "work",
  "all",
  "unread",
  "voice",
  "bots",
  "channels",
] as const;

type MessagesChatListFoldersContextValue = {
  selectedFolderId: ChatListFolderId;
  setSelectedFolderId: (id: ChatListFolderId) => void;
};

const MessagesChatListFoldersContext =
  createContext<MessagesChatListFoldersContextValue | null>(null);

export function MessagesChatListFoldersProvider({ children }: { children: ReactNode }) {
  const [selectedFolderId, setSelectedFolderIdState] = useState<ChatListFolderId>("all");

  const setSelectedFolderId = useCallback((id: ChatListFolderId) => {
    setSelectedFolderIdState(id);
  }, []);

  const value = useMemo(
    () => ({ selectedFolderId, setSelectedFolderId }),
    [selectedFolderId, setSelectedFolderId],
  );

  return (
    <MessagesChatListFoldersContext.Provider value={value}>
      {children}
    </MessagesChatListFoldersContext.Provider>
  );
}

export function useMessagesChatListFolders(): MessagesChatListFoldersContextValue {
  const ctx = useContext(MessagesChatListFoldersContext);
  if (!ctx) {
    throw new Error(
      "useMessagesChatListFolders must be used within MessagesChatListFoldersProvider",
    );
  }
  return ctx;
}

/** Safe outside provider — defaults to All. */
export function useMessagesChatListFoldersOptional(): MessagesChatListFoldersContextValue {
  const ctx = useContext(MessagesChatListFoldersContext);
  return (
    ctx ?? {
      selectedFolderId: "all",
      setSelectedFolderId: () => {},
    }
  );
}
