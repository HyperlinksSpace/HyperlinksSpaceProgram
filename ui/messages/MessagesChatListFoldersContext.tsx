import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/** Main chat list tab among Telegram folders. */
export const CHAT_LIST_FOLDER_ALL_ID = "all" as const;

/** Always-last strip action when folders exist: open folder settings. */
export const CHAT_LIST_FOLDER_EDIT_ID = "edit" as const;

/** Strip action when the account has no folders yet: create folders. */
export const CHAT_LIST_FOLDER_ADD_ID = "add" as const;

export type ChatListFolderId = typeof CHAT_LIST_FOLDER_ALL_ID | number;

export type ChatListFolderInfo = {
  id: number;
  title: string;
  iconName: string | null;
  customEmojiId: string | null;
};

export type ChatListFolderStripItem =
  | { kind: "all"; id: typeof CHAT_LIST_FOLDER_ALL_ID; title: string }
  | {
      kind: "folder";
      id: number;
      title: string;
      iconName: string | null;
      customEmojiId: string | null;
    }
  | { kind: "edit"; id: typeof CHAT_LIST_FOLDER_EDIT_ID; title: string }
  | { kind: "add"; id: typeof CHAT_LIST_FOLDER_ADD_ID; title: string };

const EDIT_FOLDERS_STRIP_ITEM: ChatListFolderStripItem = {
  kind: "edit",
  id: CHAT_LIST_FOLDER_EDIT_ID,
  title: "Edit folders",
};

const ADD_FOLDERS_STRIP_ITEM: ChatListFolderStripItem = {
  kind: "add",
  id: CHAT_LIST_FOLDER_ADD_ID,
  title: "Add folders",
};

export function buildChatListFolderStripItems(
  folders: readonly ChatListFolderInfo[],
  mainChatListPosition: number,
): ChatListFolderStripItem[] {
  // No custom folders yet → only Add folders (plus). Otherwise end with Edit folders.
  if (folders.length === 0) return [ADD_FOLDERS_STRIP_ITEM];
  const pos = Math.max(0, Math.min(Math.trunc(mainChatListPosition), folders.length));
  const items: ChatListFolderStripItem[] = [];
  for (let i = 0; i < folders.length; i++) {
    if (i === pos) {
      items.push({ kind: "all", id: CHAT_LIST_FOLDER_ALL_ID, title: "All" });
    }
    const folder = folders[i]!;
    items.push({
      kind: "folder",
      id: folder.id,
      title: folder.title,
      iconName: folder.iconName,
      customEmojiId: folder.customEmojiId,
    });
  }
  if (pos >= folders.length) {
    items.push({ kind: "all", id: CHAT_LIST_FOLDER_ALL_ID, title: "All" });
  }
  items.push(EDIT_FOLDERS_STRIP_ITEM);
  return items;
}

type MessagesChatListFoldersContextValue = {
  folders: ChatListFolderInfo[];
  mainChatListPosition: number;
  /** Ordered chat ids per folder from TDLib getChats(chatListFolder). */
  folderChatIds: Record<string, number[]>;
  /** Folder tabs plus trailing Add/Edit folders action (never empty). */
  stripItems: ChatListFolderStripItem[];
  selectedFolderId: ChatListFolderId;
  setSelectedFolderId: (id: ChatListFolderId) => void;
  setChatFoldersFromServer: (
    folders: ChatListFolderInfo[],
    mainChatListPosition?: number,
    folderChatIds?: Record<string, number[]>,
  ) => void;
};

const MessagesChatListFoldersContext =
  createContext<MessagesChatListFoldersContextValue | null>(null);

function normalizeServerFolders(raw: ChatListFolderInfo[]): ChatListFolderInfo[] {
  const out: ChatListFolderInfo[] = [];
  const seen = new Set<number>();
  for (const row of raw) {
    const id = Number(row?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const trunc = Math.trunc(id);
    if (seen.has(trunc)) continue;
    seen.add(trunc);
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const iconName =
      typeof row.iconName === "string" && row.iconName.trim() ? row.iconName.trim() : null;
    const customEmojiId =
      typeof row.customEmojiId === "string" && row.customEmojiId.trim()
        ? row.customEmojiId.trim()
        : null;
    out.push({
      id: trunc,
      title: title || `Folder ${trunc}`,
      iconName,
      customEmojiId,
    });
  }
  return out;
}

function normalizeFolderChatIds(
  raw: Record<string, number[]> | undefined,
): Record<string, number[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue;
    out[key] = value
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id !== 0)
      .map((id) => Math.trunc(id));
  }
  return out;
}

export function MessagesChatListFoldersProvider({ children }: { children: ReactNode }) {
  const [folders, setFolders] = useState<ChatListFolderInfo[]>([]);
  const [mainChatListPosition, setMainChatListPosition] = useState(0);
  const [folderChatIds, setFolderChatIds] = useState<Record<string, number[]>>({});
  const [selectedFolderId, setSelectedFolderIdState] =
    useState<ChatListFolderId>(CHAT_LIST_FOLDER_ALL_ID);

  const stripItems = useMemo(
    () => buildChatListFolderStripItems(folders, mainChatListPosition),
    [folders, mainChatListPosition],
  );

  const setSelectedFolderId = useCallback((id: ChatListFolderId) => {
    setSelectedFolderIdState(id);
  }, []);

  const setChatFoldersFromServer = useCallback(
    (
      nextFolders: ChatListFolderInfo[],
      nextMainPos?: number,
      nextFolderChatIds?: Record<string, number[]>,
    ) => {
      const normalized = normalizeServerFolders(nextFolders);
      const pos =
        typeof nextMainPos === "number" && Number.isFinite(nextMainPos) && nextMainPos >= 0
          ? Math.min(Math.trunc(nextMainPos), normalized.length)
          : normalized.length;
      setFolders(normalized);
      setMainChatListPosition(pos);
      if (nextFolderChatIds !== undefined) {
        setFolderChatIds(normalizeFolderChatIds(nextFolderChatIds));
      }
      setSelectedFolderIdState((current) => {
        if (current === CHAT_LIST_FOLDER_ALL_ID) return current;
        if (typeof current === "number" && normalized.some((folder) => folder.id === current)) {
          return current;
        }
        return CHAT_LIST_FOLDER_ALL_ID;
      });
    },
    [],
  );

  const value = useMemo(
    () => ({
      folders,
      mainChatListPosition,
      folderChatIds,
      stripItems,
      selectedFolderId,
      setSelectedFolderId,
      setChatFoldersFromServer,
    }),
    [
      folders,
      mainChatListPosition,
      folderChatIds,
      stripItems,
      selectedFolderId,
      setSelectedFolderId,
      setChatFoldersFromServer,
    ],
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

/** Safe outside provider — no server folders; strip shows Add folders. */
export function useMessagesChatListFoldersOptional(): MessagesChatListFoldersContextValue {
  const ctx = useContext(MessagesChatListFoldersContext);
  return (
    ctx ?? {
      folders: [],
      mainChatListPosition: 0,
      folderChatIds: {},
      stripItems: [ADD_FOLDERS_STRIP_ITEM],
      selectedFolderId: CHAT_LIST_FOLDER_ALL_ID,
      setSelectedFolderId: () => {},
      setChatFoldersFromServer: () => {},
    }
  );
}
