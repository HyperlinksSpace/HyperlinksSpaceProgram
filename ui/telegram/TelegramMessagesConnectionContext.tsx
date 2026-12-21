import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { buildApiUrl } from "../../api/_base";
import { resetTelegramEmojiFetchCaches } from "../components/messages/fetchTelegramEmojiBytes";
import { useAuth } from "../../auth/AuthContext";
import {
  clearTelegramMessagesExplicitDisconnect,
  hasTelegramMessagesExplicitDisconnect,
  markTelegramMessagesExplicitDisconnect,
} from "../../auth/telegramMessagesDisconnectHint";
import { getLastAuthSessionPayload } from "../../auth/lastAuthSessionCache";
import { logPageDisplay } from "../pageDisplayLog";
import { TelegramConnectSheet } from "../components/TelegramConnectSheet";
import { getApiBaseUrl } from "../../api/_base";
import { logConnectPhoneDebugComplete, logConnectPhoneTelegramResponse, logTelegramConnect } from "./telegramConnectDebug";
import { buildConnectPhoneClientDebug } from "../../shared/telegramConnectPhoneClientDebug";
import {
  isPlausibleE164Phone,
  normalizeTelegramAuthPhone,
  parseCountryCodeHint,
  resolveTelegramAuthPhoneContext,
} from "../../shared/normalizePhoneNumber";
import { mtprotoUseCurrentPhoneNumberForCode } from "./mtprotoPhoneCodeDelivery";
import { type ConnectCodeDeliveryInfo } from "./formatConnectCodeDelivery";
import {
  clearStoredMtprotoConnect,
  readStoredMtprotoConnect,
  writeStoredMtprotoConnect,
  type StoredMtprotoConnect,
} from "./mtprotoConnectSessionStorage";
import { resolveConnectSnapshotError } from "./telegramConnectSnapshotError";
import { resetMessengerClientSession } from "../messages/resetMessengerClientSession";
import { reconcileMessengerAccounts } from "../messages/messengerAccountsStore";

export type MtprotoAuthMethod = "qr" | "phone";

export type MtprotoAuthState =
  | "idle"
  | "initializing"
  | "wait_qr"
  | "wait_phone"
  | "wait_code"
  | "wait_password"
  | "ready"
  | "failed";

type TelegramMessagesConnectionCtx = {
  isTelegramMessagesConnected: boolean;
  /** TDLib `getMe` user id when messages are connected. */
  connectedTelegramUserId: number | null;
  /** Bumps when Telegram connects so inline emoji components refetch sticker bytes. */
  emojiFetchEpoch: number;
  connectPending: boolean;
  connectSheetVisible: boolean;
  /** True after MTProto auth succeeds — sheet shows checkmark until chats are loaded. */
  connectSuccessSyncing: boolean;
  connectAuthState: MtprotoAuthState;
  connectAuthMethod: MtprotoAuthMethod;
  connectQrLink: string | null;
  connectError: string | null;
  connectCodeDelivery: ConnectCodeDeliveryInfo | null;
  openConnectSheet: (opts?: { addAccount?: boolean }) => void;
  closeConnectSheet: () => void;
  refreshStatus: () => Promise<void>;
  /**
   * When chats/resync return `not_connected`, silently resume the on-disk TDLib
   * session and re-mark the product link (avoids empty chat list after tab hops).
   */
  recoverTelegramMessagesSession: () => Promise<boolean>;
  beginMtprotoConnect: (options?: {
    fresh?: boolean;
    addAccount?: boolean;
    authMethod?: MtprotoAuthMethod;
    /** Phone switch: keep code/phone UI instead of QR loading spinner */
    soft?: boolean;
  }) => Promise<void>;
  switchMessengerAccount: (slot: number) => Promise<boolean>;
  /** Current TDLib messenger slot after connect / switch. */
  activeMessengerSlot: number;
  /** Bumps after add-account or slot switch so chat lists reload independently. */
  messengerSessionEpoch: number;
  /** True while the gateway is parking one account and waking another. */
  messengerSessionSwitching: boolean;
  submitMtprotoPhone: (
    phoneNumber: string,
    hints?: { phoneDefaultCountry?: string; appLocale?: string },
  ) => Promise<void>;
  submitMtprotoCode: (code: string) => Promise<void>;
  resendMtprotoCode: () => Promise<void>;
  submitMtprotoPassword: (password: string) => Promise<void>;
  switchToQrConnect: () => Promise<void>;
  disconnectTelegramMessages: () => Promise<void>;
  /** True after the user taps Disconnect until the auth session reflects unlink. */
  userDisconnectedTelegramMessages: boolean;
};

const TelegramMessagesConnectionContext = createContext<TelegramMessagesConnectionCtx | null>(null);

function phoneAuthState(state: MtprotoAuthState): boolean {
  return state === "wait_phone" || state === "wait_code" || state === "wait_password";
}

function normalizeRestoredConnectSession(stored: StoredMtprotoConnect): StoredMtprotoConnect {
  if (phoneAuthState(stored.authState) && stored.authMethod !== "phone") {
    return { ...stored, authMethod: "phone" };
  }
  return stored;
}

const POLL_MS = 2000;
const GATEWAY_WARMUP_FAIL_BACKOFF_MS = 45_000;

function isPhoneAuthRegression(current: MtprotoAuthState, next: MtprotoAuthState): boolean {
  if (next === "failed" || next === "ready") return false;
  const advanced = new Set<MtprotoAuthState>(["wait_code", "wait_password"]);
  const regressions = new Set<MtprotoAuthState>(["idle", "initializing", "wait_qr"]);
  return advanced.has(current) && regressions.has(next);
}

function isMidConnectAuth(state: MtprotoAuthState): boolean {
  return (
    state === "initializing" ||
    state === "wait_qr" ||
    state === "wait_phone" ||
    state === "wait_code" ||
    state === "wait_password"
  );
}

export function TelegramMessagesConnectionProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, authReady, sessionTelegramMessagesConnected } = useAuth();
  const [isTelegramMessagesConnected, setConnected] = useState(false);
  const [userDisconnectedTelegramMessages, setUserDisconnectedTelegramMessages] = useState(false);
  const [connectedTelegramUserId, setConnectedTelegramUserId] = useState<number | null>(null);
  const [emojiFetchEpoch, setEmojiFetchEpoch] = useState(0);
  const [connectPending, setConnectPending] = useState(false);
  const [connectSheetVisible, setConnectSheetVisible] = useState(false);
  const [connectSuccessSyncing, setConnectSuccessSyncing] = useState(false);
  const [connectAuthState, setConnectAuthState] = useState<MtprotoAuthState>("idle");
  const [connectAuthMethod, setConnectAuthMethod] = useState<MtprotoAuthMethod>("qr");
  const [connectQrLink, setConnectQrLink] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connectCodeDelivery, setConnectCodeDelivery] = useState<ConnectCodeDeliveryInfo | null>(null);
  const connectAddAccountRef = useRef(false);
  const addAccountReturnSlotRef = useRef<number | null>(null);
  const messengerAccountsRetryRef = useRef(0);
  const lastMessengerSlotRef = useRef<number>(0);
  const [activeMessengerSlot, setActiveMessengerSlot] = useState(0);
  const [messengerSessionEpoch, setMessengerSessionEpoch] = useState(0);
  const messengerSessionEpochRef = useRef(0);
  const [messengerSessionSwitching, setMessengerSessionSwitching] = useState(false);
  const messengerSessionSwitchingRef = useRef(false);
  const attemptIdRef = useRef<string | null>(null);
  const connectAuthStateRef = useRef<MtprotoAuthState>("idle");
  const connectAuthMethodRef = useRef<MtprotoAuthMethod>("qr");
  const pollGenerationRef = useRef(0);
  const connectStartGenerationRef = useRef(0);
  const lastCodeDeliveryLogRef = useRef<string | null>(null);
  const connectStartAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const warmupInFlightRef = useRef(false);
  const reconnectInFlightRef = useRef(false);
  const wasTelegramConnectedRef = useRef(false);
  /** Mirrors `isTelegramMessagesConnected` for async recover/warmup without stale closures. */
  const connectedRef = useRef(false);
  const connectSheetVisibleRef = useRef(false);
  const connectSuccessSyncingRef = useRef(false);
  const connectSuccessShownAtRef = useRef(0);
  const connectSuccessDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** First `ready` for this connect attempt already opened the success sheet. */
  const connectReadyHandledRef = useRef(false);
  /** After status confirms DB link is gone, back off silent warmup (avoids 403 spam loops). */
  const notConnectedBackoffUntilRef = useRef(0);
  /** Blocks silent resume until auth session reflects logout. */
  const explicitDisconnectRef = useRef(false);
  const sessionTelegramMessagesConnectedRef = useRef(sessionTelegramMessagesConnected);

  useEffect(() => {
    sessionTelegramMessagesConnectedRef.current = sessionTelegramMessagesConnected;
    const sessionUsername = getLastAuthSessionPayload()?.telegram_username ?? null;
    if (sessionTelegramMessagesConnected === false) {
      explicitDisconnectRef.current = false;
      setUserDisconnectedTelegramMessages(false);
      if (sessionUsername) {
        clearTelegramMessagesExplicitDisconnect(sessionUsername);
      }
      return;
    }
    if (hasTelegramMessagesExplicitDisconnect(sessionUsername)) {
      explicitDisconnectRef.current = true;
      setUserDisconnectedTelegramMessages(true);
      setConnected(false);
      connectedRef.current = false;
    }
  }, [sessionTelegramMessagesConnected]);

  const bumpEmojiFetchEpoch = useCallback(() => {
    resetTelegramEmojiFetchCaches();
    setEmojiFetchEpoch((epoch) => epoch + 1);
  }, []);

  const setMessengerSwitching = useCallback((next: boolean) => {
    messengerSessionSwitchingRef.current = next;
    setMessengerSessionSwitching(next);
  }, []);

  const bumpMessengerSession = useCallback(() => {
    resetMessengerClientSession();
    bumpEmojiFetchEpoch();
    messengerSessionEpochRef.current += 1;
    setMessengerSessionEpoch(messengerSessionEpochRef.current);
  }, [bumpEmojiFetchEpoch]);

  useEffect(() => {
    connectedRef.current = isTelegramMessagesConnected;
    if (isTelegramMessagesConnected && !wasTelegramConnectedRef.current) {
      bumpEmojiFetchEpoch();
    }
    wasTelegramConnectedRef.current = isTelegramMessagesConnected;
  }, [bumpEmojiFetchEpoch, isTelegramMessagesConnected]);

  useEffect(() => {
    connectSheetVisibleRef.current = connectSheetVisible;
  }, [connectSheetVisible]);

  useEffect(() => {
    connectSuccessSyncingRef.current = connectSuccessSyncing;
  }, [connectSuccessSyncing]);

  const clearConnectSuccessDismissTimer = useCallback(() => {
    if (connectSuccessDismissTimerRef.current) {
      clearTimeout(connectSuccessDismissTimerRef.current);
      connectSuccessDismissTimerRef.current = null;
    }
  }, []);

  const dismissConnectSuccessSheet = useCallback(() => {
    clearConnectSuccessDismissTimer();
    connectSuccessSyncingRef.current = false;
    setConnectSuccessSyncing(false);
    connectSheetVisibleRef.current = false;
    setConnectSheetVisible(false);
    connectAuthStateRef.current = "idle";
    setConnectAuthState("idle");
    logTelegramConnect("connect_success_sheet_dismissed");
  }, [clearConnectSuccessDismissTimer]);

  const scheduleConnectSuccessDismiss = useCallback(
    (delayMs: number) => {
      clearConnectSuccessDismissTimer();
      connectSuccessDismissTimerRef.current = setTimeout(() => {
        connectSuccessDismissTimerRef.current = null;
        if (connectSuccessSyncingRef.current) {
          dismissConnectSuccessSheet();
        }
      }, delayMs);
    },
    [clearConnectSuccessDismissTimer, dismissConnectSuccessSheet],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onChatsLoaded = (event: Event) => {
      if (!connectSuccessSyncingRef.current) return;
      const detail = (event as CustomEvent<{ count?: number; sessionEpoch?: number }>).detail;
      const count = Number(detail?.count ?? 0);
      if (count <= 0) return;
      const eventEpoch = Number(detail?.sessionEpoch);
      if (Number.isFinite(eventEpoch) && eventEpoch !== messengerSessionEpochRef.current) {
        logTelegramConnect("connect_success_chats_stale_epoch", {
          count,
          eventEpoch,
          sessionEpoch: messengerSessionEpochRef.current,
        });
        return;
      }
      const elapsed = Date.now() - connectSuccessShownAtRef.current;
      const minVisibleMs = 1200;
      scheduleConnectSuccessDismiss(Math.max(0, minVisibleMs - elapsed));
      logTelegramConnect("connect_success_chats_ready", {
        count,
        elapsedMs: elapsed,
        sessionEpoch: messengerSessionEpochRef.current,
      });
    };
    document.addEventListener("hsp-telegram-chats-loaded", onChatsLoaded);
    return () => document.removeEventListener("hsp-telegram-chats-loaded", onChatsLoaded);
  }, [scheduleConnectSuccessDismiss]);

  useEffect(() => () => clearConnectSuccessDismissTimer(), [clearConnectSuccessDismissTimer]);

  const stopPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const lastKnownTelegramUserIdRef = useRef<number | null>(null);

  const refreshStatusInner = useCallback(async (): Promise<boolean> => {
    logTelegramConnect("refresh_status_start", { isAuthenticated, authReady });
    if (!isAuthenticated) {
      setConnected(false);
      setConnectedTelegramUserId(null);
      lastKnownTelegramUserIdRef.current = null;
      return false;
    }
    const sessionUsername = getLastAuthSessionPayload()?.telegram_username ?? null;
    if (hasTelegramMessagesExplicitDisconnect(sessionUsername)) {
      setConnected(false);
      lastKnownTelegramUserIdRef.current = null;
      setConnectedTelegramUserId(null);
      return false;
    }
    const statusUrl = buildApiUrl("/api/telegram-messages-status");
    try {
      const response = await fetch(statusUrl, { method: "GET", credentials: "include" });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        connected?: boolean;
        telegram_user_id?: number | null;
        messenger_slot?: number | null;
        messenger_accounts?: Array<{
          slot?: number;
          telegram_user_id?: number;
          title?: string | null;
          username?: string | null;
        }>;
        messenger_accounts_complete?: boolean;
      };
      const linked = response.ok && json.ok === true && json.connected === true;
      // Only demote here. Promoting to connected requires gatewayReady (silent warmup)
      // or a successful MTProto connect — otherwise empty chats + Menu footer appear while
      // the gateway is still dead (504 / session_not_ready).
      if (!linked) {
        setConnected(false);
      }
      const userIdRaw = Number(json.telegram_user_id);
      const nextUserId =
        Number.isFinite(userIdRaw) && userIdRaw > 0 ? Math.trunc(userIdRaw) : null;
      if (linked && typeof json.messenger_slot === "number" && Number.isFinite(json.messenger_slot)) {
        const slot = Math.floor(json.messenger_slot);
        lastMessengerSlotRef.current = slot;
        setActiveMessengerSlot(slot);
      }
      if (linked && nextUserId != null) {
        lastKnownTelegramUserIdRef.current = nextUserId;
        setConnectedTelegramUserId(nextUserId);
      } else if (linked) {
        setConnectedTelegramUserId(lastKnownTelegramUserIdRef.current);
      } else if (sessionTelegramMessagesConnectedRef.current === true) {
        // Keep last known id for side-menu avatar while silent resume runs.
        setConnectedTelegramUserId(lastKnownTelegramUserIdRef.current);
      } else {
        lastKnownTelegramUserIdRef.current = null;
        setConnectedTelegramUserId(null);
      }
      if (linked && json.messenger_accounts_complete === true && Array.isArray(json.messenger_accounts)) {
        reconcileMessengerAccounts(
          json.messenger_accounts.map((row) => ({
            slot: Number(row.slot) || 0,
            telegramUserId: Number(row.telegram_user_id) || 0,
            title: typeof row.title === "string" ? row.title : null,
            username: typeof row.username === "string" ? row.username : null,
          })),
          typeof json.messenger_slot === "number" ? Math.floor(json.messenger_slot) : lastMessengerSlotRef.current,
          nextUserId ?? lastKnownTelegramUserIdRef.current,
        );
      } else if (linked && json.messenger_accounts_complete === false) {
        if (messengerAccountsRetryRef.current < 20) {
          messengerAccountsRetryRef.current += 1;
          setTimeout(() => {
            void refreshStatusInner();
          }, 1500);
        }
      } else if (linked && json.messenger_accounts_complete === true) {
        messengerAccountsRetryRef.current = 0;
      }
      logTelegramConnect("refresh_status_ok", { connected: linked, status: response.status, url: statusUrl });
      logPageDisplay("telegram_messages_status", { connected: linked, status: response.status });
      return linked;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logTelegramConnect("refresh_status_error", { message, url: statusUrl });
      // Transient network errors must not drop a live link (TMA tab hops).
      return false;
    }
  }, [isAuthenticated, authReady]);

  const attemptSilentMtprotoResumeRef = useRef<(() => Promise<boolean>) | null>(null);

  const markGatewayWarmupFailed = useCallback((reason: string) => {
    logTelegramConnect("silent_warmup_give_up", { reason });
    notConnectedBackoffUntilRef.current = Date.now() + GATEWAY_WARMUP_FAIL_BACKOFF_MS;
    setConnected(false);
  }, []);

  const silentWarmupSession = useCallback(async (): Promise<boolean> => {
    if (warmupInFlightRef.current) return connectedRef.current;
    if (explicitDisconnectRef.current || sessionTelegramMessagesConnectedRef.current !== true) {
      return false;
    }
    if (Date.now() < notConnectedBackoffUntilRef.current) return connectedRef.current;
    // Do not fight an open QR/password sheet — resume/warmup restarts hide Connect.
    if (connectSheetVisibleRef.current || isMidConnectAuth(connectAuthStateRef.current)) {
      logTelegramConnect("silent_warmup_skip_mid_connect", {
        sheetVisible: connectSheetVisibleRef.current,
        authState: connectAuthStateRef.current,
      });
      return connectedRef.current;
    }
    warmupInFlightRef.current = true;
    logTelegramConnect("silent_warmup_start");
    try {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (connectSheetVisibleRef.current || isMidConnectAuth(connectAuthStateRef.current)) {
          logTelegramConnect("silent_warmup_abort_mid_connect", {
            attempt: attempt + 1,
            authState: connectAuthStateRef.current,
          });
          return connectedRef.current;
        }
        const response = await fetch(buildApiUrl("/api/telegram-messages-warmup"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const json = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          connected?: boolean;
          gatewayReady?: boolean;
          needsReconnect?: boolean;
          warming?: boolean;
          authState?: string;
          error?: string | null;
        };
        logTelegramConnect("silent_warmup_done", {
          attempt: attempt + 1,
          ok: json.ok ?? false,
          gatewayReady: json.gatewayReady ?? false,
          warming: json.warming ?? false,
          authState: json.authState ?? null,
          error: json.error ?? null,
          status: response.status,
        });
        // Vercel/proxy timeouts leave an empty body — never treat that as connected.
        if (response.status >= 500) {
          logTelegramConnect("silent_warmup_gateway_timeout", {
            attempt: attempt + 1,
            status: response.status,
          });
          if (attempt + 1 < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1_200));
            continue;
          }
          markGatewayWarmupFailed("http_5xx");
          return false;
        }
        if (json.needsReconnect) {
          logTelegramConnect("silent_warmup_needs_reconnect", { error: json.error ?? null });
          const resumed = await attemptSilentMtprotoResumeRef.current?.();
          if (resumed && attempt + 1 < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1_200));
            continue;
          }
          markGatewayWarmupFailed(json.error ?? "needs_reconnect");
          return false;
        }
        if (response.status === 403 && json.error === "not_connected") {
          // Only silent-resume when the product session still says linked.
          // Otherwise a fresh QR attempt starts (wait_qr) with the sheet closed
          // and the Connect footer never appears.
          if (sessionTelegramMessagesConnected === true && attempt + 1 < maxAttempts) {
            const stillLinked = await refreshStatusInner();
            if (stillLinked) {
              await new Promise((resolve) => setTimeout(resolve, 800));
              continue;
            }
            logTelegramConnect("silent_warmup_not_connected_try_resume", {
              attempt: attempt + 1,
            });
            const resumed = await attemptSilentMtprotoResumeRef.current?.();
            if (resumed) {
              notConnectedBackoffUntilRef.current = 0;
              await new Promise((resolve) => setTimeout(resolve, 800));
              continue;
            }
          }
          logTelegramConnect("silent_warmup_not_connected_confirmed", {
            attempt: attempt + 1,
          });
          notConnectedBackoffUntilRef.current = Date.now() + 60_000;
          setConnected(false);
          return false;
        }
        if (json.connected === false) {
          setConnected(false);
          return false;
        }
        if (json.gatewayReady) {
          notConnectedBackoffUntilRef.current = 0;
          setConnected(true);
          connectedRef.current = true;
          logPageDisplay("telegram_messages_gateway_ready");
          void import("../authenticatedHomeLayoutWidth").then(
            ({ readAuthenticatedHomeCompactChatLayoutSync }) => {
              if (readAuthenticatedHomeCompactChatLayoutSync()) return;
              void import("../authenticatedHomeSelectedChat").then(
                ({ getAuthenticatedHomeSelectedChatSnapshot }) => {
                  const chat = getAuthenticatedHomeSelectedChatSnapshot();
                  if (!chat) return;
                  void import("../messageChatHistoryPrefetch").then(
                    ({ prefetchChatHistoryPriority }) => {
                      prefetchChatHistoryPriority(chat);
                    },
                  );
                },
              );
            },
          );
          return true;
        }
        if (
          (json.warming ||
            json.error === "session_restoring" ||
            json.error === "warmup_timeout" ||
            json.error === "session_not_ready") &&
          attempt + 1 < maxAttempts
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, json.error === "session_restoring" ? 1_200 : 800),
          );
          continue;
        }
        // Linked in DB but gateway never became ready — try one silent resume, then Connect.
        logTelegramConnect("silent_warmup_try_resume_after_timeout", {
          attempt: attempt + 1,
          error: json.error ?? null,
        });
        const resumed = await attemptSilentMtprotoResumeRef.current?.();
        if (resumed) {
          notConnectedBackoffUntilRef.current = 0;
          setConnected(true);
          connectedRef.current = true;
          return true;
        }
        markGatewayWarmupFailed(json.error ?? "session_not_ready");
        return false;
      }
      // Exhausted warming polls — last-chance silent resume before Connect CTA.
      const resumed = await attemptSilentMtprotoResumeRef.current?.();
      if (resumed) {
        notConnectedBackoffUntilRef.current = 0;
        setConnected(true);
        connectedRef.current = true;
        return true;
      }
      markGatewayWarmupFailed("warmup_exhausted");
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logTelegramConnect("silent_warmup_error", { message });
      markGatewayWarmupFailed("warmup_exception");
      return false;
    } finally {
      warmupInFlightRef.current = false;
    }
  }, [markGatewayWarmupFailed, refreshStatusInner, sessionTelegramMessagesConnected]);

  const applyConnectSnapshot = useCallback(
    (json: {
      ok?: boolean;
      authState?: string;
      qrLink?: string | null;
      error?: string | null;
      attemptId?: string | null;
      chatCount?: number | null;
      messengerSlot?: number | null;
      telegramUserId?: number | null;
      codeDelivery?: ConnectCodeDeliveryInfo | null;
    }) => {
      const wasUserFacingConnect =
        connectSheetVisibleRef.current || isMidConnectAuth(connectAuthStateRef.current);
      const wasAlreadyConnected = connectedRef.current;
      const previousSlot = lastMessengerSlotRef.current;
      const addingAccount = connectAddAccountRef.current;

      if (json.attemptId) attemptIdRef.current = json.attemptId;
      if (typeof json.messengerSlot === "number" && Number.isFinite(json.messengerSlot)) {
        const slot = Math.floor(json.messengerSlot);
        lastMessengerSlotRef.current = slot;
        setActiveMessengerSlot(slot);
      }
      const state = json.authState ? (json.authState as MtprotoAuthState) : null;
      if (json.codeDelivery) {
        setConnectCodeDelivery(json.codeDelivery);
        const deliveryKey = JSON.stringify(json.codeDelivery);
        if (deliveryKey !== lastCodeDeliveryLogRef.current) {
          lastCodeDeliveryLogRef.current = deliveryKey;
          logTelegramConnect("connect_code_delivery", json.codeDelivery);
        }
      } else if (state !== "wait_code" && state !== "wait_password") {
        setConnectCodeDelivery(null);
        lastCodeDeliveryLogRef.current = null;
      }
      if (state) {
        const current = connectAuthStateRef.current;
        if (
          isPhoneAuthRegression(current, state) &&
          connectAuthMethodRef.current === "phone"
        ) {
          logTelegramConnect("connect_snapshot_ignored_regression", { current, next: state });
          return;
        }
        setConnectAuthState(state);
        connectAuthStateRef.current = state;
      }
      if (json.qrLink && connectAuthMethodRef.current === "qr") {
        setConnectQrLink(json.qrLink);
      } else if (state === "ready" || state === "failed" || state === "idle") {
        setConnectQrLink(null);
      }
      setConnectError(resolveConnectSnapshotError(json.error, state, json.ok));

      if (state === "ready") {
        if (explicitDisconnectRef.current && !wasUserFacingConnect) {
          logTelegramConnect("connect_success_ignored_after_disconnect");
          stopPolling();
          attemptIdRef.current = null;
          clearStoredMtprotoConnect();
          connectAuthStateRef.current = "idle";
          setConnectAuthState("idle");
          return;
        }
        notConnectedBackoffUntilRef.current = 0;
        explicitDisconnectRef.current = false;
        setUserDisconnectedTelegramMessages(false);
        const linkedUsername = getLastAuthSessionPayload()?.telegram_username;
        if (linkedUsername) {
          clearTelegramMessagesExplicitDisconnect(linkedUsername);
        }
        connectedRef.current = true;
        setConnected(true);
        const userInitiatedConnect = wasUserFacingConnect;
        const firstReady = !connectReadyHandledRef.current;
        connectReadyHandledRef.current = true;
        const liveUserId = Number(json.telegramUserId);
        if (Number.isFinite(liveUserId) && liveUserId > 0) {
          lastKnownTelegramUserIdRef.current = Math.trunc(liveUserId);
          setConnectedTelegramUserId(Math.trunc(liveUserId));
        }
        const slotChanged =
          typeof json.messengerSlot === "number" &&
          Number.isFinite(json.messengerSlot) &&
          Math.floor(json.messengerSlot) !== previousSlot;
        if (
          firstReady &&
          wasAlreadyConnected &&
          (addingAccount || slotChanged || messengerSessionSwitchingRef.current)
        ) {
          bumpMessengerSession();
        }
        if (firstReady) setMessengerSwitching(false);
        if (userInitiatedConnect) {
          if (firstReady) {
            connectSuccessShownAtRef.current = Date.now();
            connectSuccessSyncingRef.current = true;
            setConnectSuccessSyncing(true);
            connectSheetVisibleRef.current = true;
            setConnectSheetVisible(true);
            scheduleConnectSuccessDismiss(45_000);
          }
        } else if (firstReady) {
          setConnectSheetVisible(false);
        }
        stopPolling();
        clearStoredMtprotoConnect();
        setConnectCodeDelivery(null);
        logTelegramConnect("connect_success", {
          chatCount: json.chatCount ?? null,
          firstReady,
        });
        logPageDisplay("telegram_messages_connected");
        if (typeof document !== "undefined") {
          document.dispatchEvent(new CustomEvent("hsp-auth-session-updated"));
        }
        void refreshStatusInner();
        if (!userInitiatedConnect) {
          connectAuthStateRef.current = "idle";
          setConnectAuthState("idle");
        }
      } else if (state === "failed") {
        stopPolling();
        clearStoredMtprotoConnect();
        setMessengerSwitching(false);
      } else if (state && isMidConnectAuth(state) && attemptIdRef.current) {
        writeStoredMtprotoConnect({
          attemptId: attemptIdRef.current,
          authState: state,
          authMethod: connectAuthMethodRef.current,
        });
      }
    },
    [stopPolling, refreshStatusInner, scheduleConnectSuccessDismiss, bumpMessengerSession, setMessengerSwitching],
  );

  const pollConnectStatus = useCallback(async () => {
    const generation = pollGenerationRef.current;
    const attemptId = attemptIdRef.current;
    if (!attemptId) return;
    const url = buildApiUrl(
      `/api/telegram-mtproto-connect-status?attemptId=${encodeURIComponent(attemptId)}`,
    );
    try {
      const response = await fetch(url, { method: "GET", credentials: "include" });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        authState?: string;
        qrLink?: string | null;
        error?: string | null;
        chatCount?: number | null;
        messengerSlot?: number | null;
        telegramUserId?: number | null;
        codeDelivery?: ConnectCodeDeliveryInfo | null;
      };
      logTelegramConnect("connect_poll", {
        status: response.status,
        authState: json.authState ?? null,
        error: json.error ?? null,
        codeDeliveryType: json.codeDelivery?.type ?? null,
        phoneMasked: json.codeDelivery?.phoneMasked ?? null,
      });
      if (generation !== pollGenerationRef.current) return;
      // Gateway lost the in-memory attempt (restart / race). Do not keep polling a dead id.
      if (
        response.status === 404 ||
        json.error === "attempt_not_found" ||
        json.error === "not_found"
      ) {
        logTelegramConnect("connect_poll_attempt_lost", {
          attemptId,
          status: response.status,
          error: json.error ?? null,
        });
        attemptIdRef.current = null;
        clearStoredMtprotoConnect();
        applyConnectSnapshot({
          ok: false,
          authState: "failed",
          error: "gateway_attempt_lost",
          attemptId: null,
        });
        return;
      }
      applyConnectSnapshot({ ...json, attemptId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logTelegramConnect("connect_poll_error", { message });
    }
  }, [applyConnectSnapshot]);

  const startPolling = useCallback(() => {
    stopPolling();
    void pollConnectStatus();
    pollTimerRef.current = setInterval(() => {
      void pollConnectStatus();
    }, POLL_MS);
  }, [pollConnectStatus, stopPolling]);

  const clearSilentMidConnect = useCallback(() => {
    stopPolling();
    attemptIdRef.current = null;
    clearStoredMtprotoConnect();
    connectAuthStateRef.current = "idle";
    setConnectAuthState("idle");
    setConnectAuthMethod("qr");
    connectAuthMethodRef.current = "qr";
    setConnectQrLink(null);
    setConnectError(null);
    setConnected(false);
  }, [stopPolling]);

  const attemptSilentMtprotoResume = useCallback(async (): Promise<boolean> => {
    if (
      reconnectInFlightRef.current ||
      !isAuthenticated ||
      explicitDisconnectRef.current ||
      sessionTelegramMessagesConnectedRef.current !== true
    ) {
      return false;
    }
    reconnectInFlightRef.current = true;
    logTelegramConnect("silent_resume_start");
    try {
      const response = await fetch(buildApiUrl("/api/telegram-mtproto-connect-start"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: true, authMethod: "qr" }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        authState?: string;
        error?: string | null;
        attemptId?: string | null;
        chatCount?: number | null;
      };
      logTelegramConnect("silent_resume_done", {
        status: response.status,
        authState: json.authState ?? null,
        error: json.error ?? null,
      });
      if (json.authState === "ready") {
        applyConnectSnapshot({ ...json, attemptId: json.attemptId ?? undefined });
        return true;
      }
      // Mid-connect (wait_qr / phone) means there is no restorable session — do not
      // background-poll with the sheet closed; that hides the Connect footer.
      if (json.authState && isMidConnectAuth(json.authState as MtprotoAuthState)) {
        logTelegramConnect("silent_resume_needs_user_connect", {
          authState: json.authState,
        });
        clearSilentMidConnect();
      }
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logTelegramConnect("silent_resume_error", { message });
      return false;
    } finally {
      reconnectInFlightRef.current = false;
    }
  }, [applyConnectSnapshot, clearSilentMidConnect, isAuthenticated]);

  attemptSilentMtprotoResumeRef.current = attemptSilentMtprotoResume;

  const recoverTelegramMessagesSession = useCallback(async (): Promise<boolean> => {
    if (connectedRef.current) return true;
    if (explicitDisconnectRef.current) {
      logTelegramConnect("recover_session_skip_user_disconnect");
      return false;
    }
    if (connectSheetVisibleRef.current || isMidConnectAuth(connectAuthStateRef.current)) {
      logTelegramConnect("recover_session_skip_mid_connect", {
        authState: connectAuthStateRef.current,
      });
      return false;
    }
    if (Date.now() < notConnectedBackoffUntilRef.current) {
      logTelegramConnect("recover_session_backoff", {
        remainingMs: notConnectedBackoffUntilRef.current - Date.now(),
      });
      return false;
    }
    if (reconnectInFlightRef.current || warmupInFlightRef.current) {
      // Another recovery is already running — wait briefly, then report real gateway state.
      await new Promise((resolve) => setTimeout(resolve, 400));
      return connectedRef.current;
    }
    logTelegramConnect("recover_session_start", {
      sessionLinked: sessionTelegramMessagesConnected === true,
    });
    const linked = await refreshStatusInner();
    if (linked) {
      // Await warmup: returning true on DB-link alone caused loadChats→recover thrash
      // while gateway stayed session_not_ready / warmup_timeout.
      return silentWarmupSession();
    }
    // No product link — show Connect; do not start a silent QR attempt.
    if (sessionTelegramMessagesConnected !== true) {
      clearSilentMidConnect();
      return false;
    }
    const resumed = await attemptSilentMtprotoResume();
    if (resumed) {
      notConnectedBackoffUntilRef.current = 0;
      return silentWarmupSession();
    }
    // Resume may have re-marked DB while authState wasn't "ready" yet.
    return silentWarmupSession();
  }, [
    attemptSilentMtprotoResume,
    clearSilentMidConnect,
    refreshStatusInner,
    sessionTelegramMessagesConnected,
    silentWarmupSession,
  ]);

  const refreshStatus = useCallback(async (): Promise<void> => {
    const linked = await refreshStatusInner();
    if (
      !linked &&
      sessionTelegramMessagesConnected === true &&
      !explicitDisconnectRef.current
    ) {
      void recoverTelegramMessagesSession();
    } else if (linked && !connectedRef.current) {
      void silentWarmupSession();
    }
  }, [
    recoverTelegramMessagesSession,
    refreshStatusInner,
    sessionTelegramMessagesConnected,
    silentWarmupSession,
  ]);

  useEffect(() => {
    if (!authReady) return;
    const sessionUsername = getLastAuthSessionPayload()?.telegram_username ?? null;
    if (!hasTelegramMessagesExplicitDisconnect(sessionUsername)) return;
    explicitDisconnectRef.current = true;
    setUserDisconnectedTelegramMessages(true);
    setConnected(false);
    connectedRef.current = false;
  }, [authReady]);

  useEffect(() => {
    logTelegramConnect("provider_mount", { apiBase: getApiBaseUrl(), isAuthenticated, authReady });
    const storedRaw = readStoredMtprotoConnect();
    const stored = storedRaw ? normalizeRestoredConnectSession(storedRaw) : null;
    if (stored?.attemptId && isMidConnectAuth(stored.authState)) {
      attemptIdRef.current = stored.attemptId;
      connectAuthMethodRef.current = stored.authMethod;
      setConnectAuthMethod(stored.authMethod);
      logTelegramConnect("connect_session_restored", {
        authState: stored.authState,
        authMethod: stored.authMethod,
        resumeOnSheetOpen: true,
      });
      void (async () => {
        const url = buildApiUrl(
          `/api/telegram-mtproto-connect-status?attemptId=${encodeURIComponent(stored.attemptId!)}`,
        );
        try {
          const response = await fetch(url, { method: "GET", credentials: "include" });
          const json = (await response.json().catch(() => ({}))) as {
            error?: string | null;
            codeDelivery?: ConnectCodeDeliveryInfo | null;
          };
          if (
            response.status === 404 ||
            json.error === "attempt_not_found" ||
            json.error === "not_found"
          ) {
            attemptIdRef.current = null;
            clearStoredMtprotoConnect();
            logTelegramConnect("connect_session_restore_stale", {});
            return;
          }
          if (json.codeDelivery) {
            setConnectCodeDelivery(json.codeDelivery);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logTelegramConnect("connect_session_restore_check_error", { message });
        }
      })();
    }
  }, []);

  useEffect(() => {
    if (!connectSheetVisible) return;
    if (!attemptIdRef.current || !isMidConnectAuth(connectAuthState)) return;
    // Only poll while the connect sheet is open — silent background wait_qr hides Connect.
    startPolling();
  }, [connectAuthState, connectSheetVisible, startPolling]);

  useEffect(() => {
    if (!isAuthenticated) {
      setConnected(false);
      return;
    }
    if (userDisconnectedTelegramMessages || explicitDisconnectRef.current) {
      setConnected(false);
      return;
    }
    if (sessionTelegramMessagesConnected === true) {
      void silentWarmupSession();
    } else if (sessionTelegramMessagesConnected === false) {
      setConnected(false);
    }
  }, [
    isAuthenticated,
    sessionTelegramMessagesConnected,
    silentWarmupSession,
    userDisconnectedTelegramMessages,
  ]);

  useEffect(() => {
    if (!authReady || !isAuthenticated) return;
    if (userDisconnectedTelegramMessages || explicitDisconnectRef.current) return;
    void (async () => {
      const connected = await refreshStatusInner();
      if (connected || sessionTelegramMessagesConnected === true) {
        void silentWarmupSession();
      }
    })();
  }, [
    authReady,
    isAuthenticated,
    refreshStatusInner,
    silentWarmupSession,
    sessionTelegramMessagesConnected,
    userDisconnectedTelegramMessages,
  ]);

  useEffect(() => {
    if (!authReady || !isAuthenticated || sessionTelegramMessagesConnected !== true) return;
    if (userDisconnectedTelegramMessages || explicitDisconnectRef.current) return;
    if (isTelegramMessagesConnected) return;
    const timer = setInterval(() => {
      if (warmupInFlightRef.current || reconnectInFlightRef.current) return;
      void silentWarmupSession();
    }, 15_000);
    return () => clearInterval(timer);
  }, [
    authReady,
    isAuthenticated,
    isTelegramMessagesConnected,
    sessionTelegramMessagesConnected,
    silentWarmupSession,
    userDisconnectedTelegramMessages,
  ]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const beginMtprotoConnect = useCallback(async (options?: {
    fresh?: boolean;
    addAccount?: boolean;
    authMethod?: MtprotoAuthMethod;
    soft?: boolean;
  }) => {
    const authMethod: MtprotoAuthMethod = options?.authMethod === "phone" ? "phone" : "qr";
    const softPhoneStart = Boolean(options?.soft) && authMethod === "phone";
    const addAccount = Boolean(options?.addAccount) || connectAddAccountRef.current;
    const userReconnectViaSheet =
      explicitDisconnectRef.current && connectSheetVisibleRef.current;
    const useFresh =
      addAccount ||
      Boolean(options?.fresh) ||
      userReconnectViaSheet ||
      (sessionTelegramMessagesConnectedRef.current !== true && !softPhoneStart);
    const current = connectAuthStateRef.current;
    if (
      !useFresh &&
      !addAccount &&
      authMethod === "qr" &&
      connectAuthMethodRef.current === "phone" &&
      (current === "wait_code" || current === "wait_phone" || current === "wait_password")
    ) {
      logTelegramConnect("connect_start_skipped_phone_in_progress", { current, authMethod });
      if (attemptIdRef.current) startPolling();
      return;
    }
    connectReadyHandledRef.current = false;
    connectStartGenerationRef.current += 1;
    const startGeneration = connectStartGenerationRef.current;
    connectStartAbortRef.current?.abort();
    const abortController = new AbortController();
    connectStartAbortRef.current = abortController;
    pollGenerationRef.current += 1;
    setConnectAuthMethod(authMethod);
    connectAuthMethodRef.current = authMethod;
    const startUrl = buildApiUrl("/api/telegram-mtproto-connect-start");
    logTelegramConnect("connect_start", {
      url: startUrl,
      isAuthenticated,
      fresh: useFresh,
      addAccount,
      authMethod,
      resume: !useFresh && !addAccount,
    });
    setConnectPending(true);
    setConnectError(null);
    if (softPhoneStart) {
      // Keep QR and current step visible while the phone session starts.
    } else if (!useFresh && attemptIdRef.current && isMidConnectAuth(current)) {
      setConnectQrLink(null);
    } else {
      setConnectAuthState("initializing");
      connectAuthStateRef.current = "initializing";
      setConnectQrLink(null);
    }
    if (useFresh || addAccount) {
      attemptIdRef.current = null;
    }
    if (addAccount) {
      addAccountReturnSlotRef.current = lastMessengerSlotRef.current;
      setMessengerSwitching(true);
      resetMessengerClientSession();
    }
    try {
      const body: Record<string, unknown> = addAccount
        ? { addAccount: true, fresh: true, authMethod }
        : useFresh
          ? { fresh: true, authMethod }
          : softPhoneStart
            ? { fresh: false, authMethod }
            : { resume: true, authMethod };
      const response = await fetch(startUrl, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: abortController.signal,
      });
      if (startGeneration !== connectStartGenerationRef.current) return;
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        attemptId?: string;
        authState?: string;
        qrLink?: string | null;
        error?: string | null;
        chatCount?: number | null;
        messengerSlot?: number | null;
        debug?: Record<string, unknown>;
      };
      logTelegramConnect("connect_response", {
        status: response.status,
        authState: json.authState ?? null,
        error: json.error ?? null,
        debug: json.debug ?? null,
        messengerSlot: json.messengerSlot ?? null,
      });
      if (startGeneration !== connectStartGenerationRef.current) return;
      applyConnectSnapshot(json);
      if (
        json.attemptId ||
        json.authState === "wait_qr" ||
        json.authState === "wait_phone" ||
        json.authState === "wait_code" ||
        json.authState === "initializing" ||
        json.authState === "wait_password"
      ) {
        startPolling();
      }
      if (!response.ok && json.authState !== "wait_qr" && json.authState !== "wait_phone") {
        setConnectAuthState("failed");
        connectAuthStateRef.current = "failed";
        setConnectError(
          json.error ||
            (response.status === 504 ? "gateway_timeout_retry" : `HTTP_${response.status}`),
        );
        if (addAccount) setMessengerSwitching(false);
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        logTelegramConnect("connect_aborted");
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setConnectAuthState("failed");
      connectAuthStateRef.current = "failed";
      setConnectError(message);
      logTelegramConnect("connect_error", { message });
      if (addAccount) setMessengerSwitching(false);
    } finally {
      if (startGeneration === connectStartGenerationRef.current) {
        setConnectPending(false);
        logTelegramConnect("connect_finished");
      }
    }
  }, [applyConnectSnapshot, isAuthenticated, startPolling, setMessengerSwitching]);

  const waitForPhoneGatewayReady = useCallback(
    async (timeoutMs: number): Promise<"ready" | "failed" | "stuck_qr" | "timeout"> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (connectAuthStateRef.current === "failed") return "failed";
        if (attemptIdRef.current) {
          await pollConnectStatus();
          if (connectAuthStateRef.current === "wait_phone") return "ready";
          if (connectAuthStateRef.current === "failed") return "failed";
          if (
            connectAuthMethodRef.current === "phone" &&
            connectAuthStateRef.current === "wait_qr"
          ) {
            return "stuck_qr";
          }
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      if (connectAuthStateRef.current === "wait_phone") return "ready";
      if (
        connectAuthMethodRef.current === "phone" &&
        connectAuthStateRef.current === "wait_qr"
      ) {
        return "stuck_qr";
      }
      return "timeout";
    },
    [pollConnectStatus],
  );

  const submitMtprotoPhone = useCallback(
    async (
      phoneNumber: string,
      hints?: { phoneDefaultCountry?: string; appLocale?: string },
    ) => {
      if (!phoneNumber.trim()) return;
      const phoneCtx = resolveTelegramAuthPhoneContext(hints?.appLocale);
      const defaultCountry =
        parseCountryCodeHint(hints?.phoneDefaultCountry) ?? phoneCtx.defaultCountry;
      const clientPhoneDebug = buildConnectPhoneClientDebug(phoneNumber, {
        languageTags: phoneCtx.languageTags,
        appLocale: hints?.appLocale,
        defaultCountry,
      });
      const normalized = normalizeTelegramAuthPhone(phoneNumber, {
        languageTags: phoneCtx.languageTags,
        appLocale: hints?.appLocale,
        defaultCountry,
      });
      logTelegramConnect("connect_phone_input_debug", { client: clientPhoneDebug, normalizedMasked: clientPhoneDebug.normalizedE164Masked });
      if (!isPlausibleE164Phone(normalized)) {
        setConnectError("invalid_phone_number");
        logTelegramConnect("connect_phone_debug_summary", {
          message:
            "Phone could not be normalized to plausible E.164 before contacting Telegram. See connect_phone_input_debug for defaultCountry, libPhoneValid, and normalizedE164Masked.",
        });
        return;
      }
      if (connectAuthStateRef.current === "wait_code" || connectAuthStateRef.current === "wait_password") {
        return;
      }
      logTelegramConnect("connect_phone_submit", {
        authState: connectAuthStateRef.current,
        authMethod: connectAuthMethodRef.current,
        hasAttemptId: Boolean(attemptIdRef.current),
        client: clientPhoneDebug,
      });
      setConnectPending(true);
      setConnectError(null);
      try {
        const hasLivePhoneSession =
          Boolean(attemptIdRef.current) &&
          (connectAuthStateRef.current === "wait_phone" ||
            (connectAuthStateRef.current === "initializing" && connectAuthMethodRef.current === "phone"));
        if (hasLivePhoneSession) {
          connectAuthMethodRef.current = "phone";
          setConnectAuthMethod("phone");
        } else {
          const needsPhoneSession =
            !attemptIdRef.current ||
            connectAuthStateRef.current === "idle" ||
            connectAuthStateRef.current === "failed" ||
            connectAuthStateRef.current === "wait_qr";
          if (needsPhoneSession) {
            stopPolling();
            setConnectAuthMethod("phone");
            connectAuthMethodRef.current = "phone";
            const switchingFromQr = connectAuthStateRef.current === "wait_qr";
            let phoneGatewayReady: Awaited<ReturnType<typeof waitForPhoneGatewayReady>> = "timeout";
            for (let startTry = 0; startTry < 2; startTry++) {
              const useFresh =
                switchingFromQr ||
                startTry > 0 ||
                !attemptIdRef.current ||
                connectAuthStateRef.current === "failed";
              await beginMtprotoConnect({
                fresh: useFresh,
                authMethod: "phone",
                soft: startTry === 0 && !useFresh,
              });
              phoneGatewayReady = await waitForPhoneGatewayReady(useFresh ? 45_000 : 25_000);
              if (phoneGatewayReady === "ready") break;
              if (phoneGatewayReady === "failed") break;
              if (phoneGatewayReady === "stuck_qr" && startTry === 0) {
                logTelegramConnect("connect_phone_retry_force_fresh_after_qr_stuck");
                continue;
              }
              break;
            }
            if (phoneGatewayReady !== "ready") {
              setConnectError(
                connectAuthStateRef.current === "failed"
                  ? "session_expired_restart"
                  : phoneGatewayReady === "stuck_qr"
                    ? "telegram_network_unreachable"
                    : "telegram_network_unreachable",
              );
              return;
            }
          }
        }

        const attemptId = attemptIdRef.current;
        if (!attemptId) {
          setConnectError("session_expired_restart");
          return;
        }

        const response = await fetch(buildApiUrl("/api/telegram-mtproto-connect-phone"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            attemptId,
            phoneNumber: normalized,
            phoneDefaultCountry: defaultCountry ?? null,
            isCurrentPhoneNumber: mtprotoUseCurrentPhoneNumberForCode(),
            clientPhoneDebug,
          }),
        });
        const json = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          attemptId?: string | null;
          authState?: string;
          error?: string | null;
          chatCount?: number | null;
          messengerSlot?: number | null;
          qrLink?: string | null;
          codeDelivery?: ConnectCodeDeliveryInfo | null;
          phoneDebug?: import("../../shared/telegramConnectPhoneDebug").ConnectPhoneSubmitDebug | null;
        };
        logConnectPhoneTelegramResponse(response.status, json, {
          attemptId,
          phoneSentMasked:
            json.codeDelivery?.phoneMasked ??
            clientPhoneDebug.normalizedE164Masked,
          phoneDefaultCountry: defaultCountry ?? null,
          isCurrentPhoneNumber: mtprotoUseCurrentPhoneNumberForCode(),
        });
        logConnectPhoneDebugComplete(response.status, json, clientPhoneDebug);
        logTelegramConnect("connect_phone_response", {
          status: response.status,
          authState: json.authState ?? null,
          error: json.error ?? null,
          codeDeliveryType: json.codeDelivery?.type ?? null,
          codeDeliveryNextType: json.codeDelivery?.nextType ?? null,
          codeDeliveryTimeoutSec: json.codeDelivery?.timeoutSec ?? null,
          phoneMasked: json.codeDelivery?.phoneMasked ?? null,
          codeLength: json.codeDelivery?.codeLength ?? null,
        });
        if (!json.authState) {
          setConnectError(json.error || `HTTP_${response.status}`);
          startPolling();
          return;
        }
        if (!response.ok || json.ok === false) {
          setConnectError(json.error || `HTTP_${response.status}`);
          applyConnectSnapshot({ ...json, attemptId });
          return;
        }
        applyConnectSnapshot({ ...json, attemptId });
        if (json.authState !== "ready" && json.authState !== "failed") {
          startPolling();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setConnectError(message.includes("Failed to fetch") ? "network_error" : message);
        startPolling();
      } finally {
        setConnectPending(false);
      }
    },
    [applyConnectSnapshot, startPolling, beginMtprotoConnect, waitForPhoneGatewayReady, stopPolling],
  );

  const submitMtprotoCode = useCallback(
    async (code: string) => {
      const attemptId = attemptIdRef.current;
      if (!attemptId || !code.trim()) return;
      setConnectPending(true);
      setConnectError(null);
      try {
        const response = await fetch(buildApiUrl("/api/telegram-mtproto-connect-code"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attemptId, code }),
        });
        const json = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          authState?: string;
          error?: string | null;
          chatCount?: number | null;
        };
        if (!json.authState) {
          setConnectError(json.error || `HTTP_${response.status}`);
          startPolling();
          return;
        }
        applyConnectSnapshot({ ...json, attemptId });
        if (json.authState !== "ready" && json.authState !== "failed") {
          startPolling();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setConnectError(message.includes("Failed to fetch") ? "network_error" : message);
        startPolling();
      } finally {
        setConnectPending(false);
      }
    },
    [applyConnectSnapshot, startPolling],
  );

  const resendMtprotoCode = useCallback(async () => {
    const attemptId = attemptIdRef.current;
    if (!attemptId || connectAuthStateRef.current !== "wait_code") return;
    setConnectPending(true);
    setConnectError(null);
    try {
      const response = await fetch(buildApiUrl("/api/telegram-mtproto-connect-resend-code"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        authState?: string;
        error?: string | null;
        chatCount?: number | null;
        codeDelivery?: ConnectCodeDeliveryInfo | null;
      };
      logTelegramConnect("connect_resend_response", {
        status: response.status,
        authState: json.authState ?? null,
        error: json.error ?? null,
        codeDeliveryType: json.codeDelivery?.type ?? null,
        codeDeliveryNextType: json.codeDelivery?.nextType ?? null,
      });
      applyConnectSnapshot({ ...json, attemptId });
      if (json.authState !== "ready" && json.authState !== "failed") {
        startPolling();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConnectError(message.includes("Failed to fetch") ? "network_error" : message);
      startPolling();
    } finally {
      setConnectPending(false);
    }
  }, [applyConnectSnapshot, startPolling]);

  const switchToQrConnect = useCallback(async () => {
    stopPolling();
    setConnectPending(true);
    setConnectError(null);
    setConnectCodeDelivery(null);
    lastCodeDeliveryLogRef.current = null;
    setConnectAuthMethod("qr");
    connectAuthMethodRef.current = "qr";
    try {
      await beginMtprotoConnect({ fresh: true, authMethod: "qr" });
    } finally {
      setConnectPending(false);
    }
  }, [beginMtprotoConnect, stopPolling]);

  const submitMtprotoPassword = useCallback(
    async (password: string) => {
      const attemptId = attemptIdRef.current;
      if (!attemptId || !password.trim()) return;
      setConnectPending(true);
      setConnectError(null);
      try {
        const response = await fetch(buildApiUrl("/api/telegram-mtproto-connect-password"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attemptId, password }),
        });
        const json = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          authState?: string;
          error?: string | null;
          chatCount?: number | null;
        };
        logTelegramConnect("connect_password_response", {
          status: response.status,
          authState: json.authState ?? null,
          error: json.error ?? null,
          ok: json.ok ?? null,
        });
        if (!json.authState) {
          setConnectError(json.error || `HTTP_${response.status}`);
          startPolling();
          return;
        }
        applyConnectSnapshot({ ...json, attemptId });
        if (json.authState !== "ready" && json.authState !== "failed") {
          startPolling();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setConnectError(message.includes("Failed to fetch") ? "network_error" : message);
        logTelegramConnect("connect_password_error", { message });
        startPolling();
      } finally {
        setConnectPending(false);
      }
    },
    [applyConnectSnapshot, startPolling],
  );

  const openConnectSheet = useCallback((opts?: { addAccount?: boolean }) => {
    logTelegramConnect("open_connect_sheet", { addAccount: Boolean(opts?.addAccount) });
    connectAddAccountRef.current = Boolean(opts?.addAccount);
    connectReadyHandledRef.current = false;
    notConnectedBackoffUntilRef.current = 0;
    connectSheetVisibleRef.current = true;
    setConnectSheetVisible(true);
    const storedRaw = readStoredMtprotoConnect();
    const stored = storedRaw ? normalizeRestoredConnectSession(storedRaw) : null;
    const storedMid =
      Boolean(stored?.attemptId) &&
      attemptIdRef.current === stored?.attemptId &&
      isMidConnectAuth(stored!.authState);
    const current = connectAuthStateRef.current;

    if (opts?.addAccount) {
      setConnectAuthState("idle");
      connectAuthStateRef.current = "idle";
      setConnectAuthMethod("qr");
      connectAuthMethodRef.current = "qr";
      setConnectError(null);
      setConnectQrLink(null);
      return;
    }

    if (storedMid && stored) {
      setConnectAuthState(stored.authState);
      connectAuthStateRef.current = stored.authState;
      setConnectAuthMethod(stored.authMethod);
      connectAuthMethodRef.current = stored.authMethod;
      startPolling();
      void pollConnectStatus();
      return;
    }

    if (isMidConnectAuth(current)) {
      if (attemptIdRef.current) {
        startPolling();
        void pollConnectStatus();
      }
      return;
    }

    setConnectAuthState("idle");
    connectAuthStateRef.current = "idle";
    setConnectAuthMethod("qr");
    connectAuthMethodRef.current = "qr";
    setConnectError(null);
    setConnectQrLink(null);
  }, [pollConnectStatus, startPolling]);

  const switchMessengerAccount = useCallback(async (slot: number): Promise<boolean> => {
    const startUrl = buildApiUrl("/api/telegram-mtproto-connect-start");
    logTelegramConnect("switch_messenger_slot", { slot });
    setMessengerSwitching(true);
    resetMessengerClientSession();
    try {
      const response = await fetch(startUrl, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ switchSlot: slot }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        authState?: string;
        error?: string | null;
        attemptId?: string | null;
        messengerSlot?: number | null;
        telegramUserId?: number | null;
      };
      if (typeof json.messengerSlot === "number") {
        lastMessengerSlotRef.current = Math.floor(json.messengerSlot);
        setActiveMessengerSlot(Math.floor(json.messengerSlot));
      }
      if (!response.ok || json.authState === "failed") {
        logTelegramConnect("switch_messenger_slot_failed", { error: json.error ?? null });
        return false;
      }
      let authState = json.authState ?? null;
      let telegramUserId = json.telegramUserId ?? null;
      const attemptId = typeof json.attemptId === "string" ? json.attemptId.trim() : "";
      if (authState !== "ready" && attemptId) {
        const deadline = Date.now() + 45_000;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          const poll = await fetch(
            buildApiUrl(
              `/api/telegram-mtproto-connect-status?attemptId=${encodeURIComponent(attemptId)}`,
            ),
            { method: "GET", credentials: "include" },
          );
          const pollJson = (await poll.json().catch(() => ({}))) as {
            authState?: string;
            error?: string | null;
            messengerSlot?: number | null;
            telegramUserId?: number | null;
          };
          authState = pollJson.authState ?? authState;
          if (typeof pollJson.messengerSlot === "number") {
            lastMessengerSlotRef.current = Math.floor(pollJson.messengerSlot);
            setActiveMessengerSlot(Math.floor(pollJson.messengerSlot));
          }
          if (typeof pollJson.telegramUserId === "number" && pollJson.telegramUserId > 0) {
            telegramUserId = pollJson.telegramUserId;
          }
          if (authState === "ready" || authState === "failed") break;
        }
      }
      if (authState !== "ready") {
        logTelegramConnect("switch_messenger_slot_failed", {
          error: json.error ?? authState ?? "not_ready",
        });
        return false;
      }
      if (lastMessengerSlotRef.current !== slot) {
        logTelegramConnect("switch_messenger_slot_failed", {
          error: "slot_mismatch",
        });
        return false;
      }
      if (typeof telegramUserId === "number" && telegramUserId > 0) {
        lastKnownTelegramUserIdRef.current = Math.trunc(telegramUserId);
        setConnectedTelegramUserId(Math.trunc(telegramUserId));
      }
      setConnected(true);
      connectedRef.current = true;
      if (typeof document !== "undefined") {
        document.dispatchEvent(new CustomEvent("hsp-auth-session-updated"));
      }
      await refreshStatusInner();
      return true;
    } catch (error) {
      logTelegramConnect("switch_messenger_slot_error", {
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      bumpMessengerSession();
      setMessengerSwitching(false);
    }
  }, [bumpMessengerSession, refreshStatusInner, setMessengerSwitching]);

  const closeConnectSheet = useCallback(() => {
    logTelegramConnect("close_connect_sheet");
    const attemptId = attemptIdRef.current;
    const midAuth = isMidConnectAuth(connectAuthStateRef.current);
    const restoreSlot = addAccountReturnSlotRef.current;
    const shouldRestoreAddAccount =
      connectAddAccountRef.current &&
      restoreSlot != null &&
      connectAuthStateRef.current !== "ready";
    if (attemptId && midAuth) {
      void fetch(buildApiUrl("/api/telegram-mtproto-connect-abort"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId }),
      })
        .catch(() => undefined)
        .then(() => {
          if (!shouldRestoreAddAccount || restoreSlot == null) return;
          return fetch(buildApiUrl("/api/telegram-mtproto-connect-start"), {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ switchSlot: restoreSlot }),
          });
        })
        .then(() => {
          if (shouldRestoreAddAccount) void refreshStatusInner();
        })
        .catch(() => undefined);
    } else if (shouldRestoreAddAccount && restoreSlot != null) {
      void fetch(buildApiUrl("/api/telegram-mtproto-connect-start"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ switchSlot: restoreSlot }),
      })
        .then(() => refreshStatusInner())
        .catch(() => undefined);
    }
    addAccountReturnSlotRef.current = null;
    connectSheetVisibleRef.current = false;
    stopPolling();
    connectStartAbortRef.current?.abort();
    connectStartGenerationRef.current += 1;
    pollGenerationRef.current += 1;
    clearConnectSuccessDismissTimer();
    connectSuccessSyncingRef.current = false;
    setConnectSuccessSyncing(false);
    connectReadyHandledRef.current = false;
    setConnectSheetVisible(false);
    setConnectPending(false);
    setConnectAuthState("idle");
    connectAuthStateRef.current = "idle";
    setConnectAuthMethod("qr");
    connectAuthMethodRef.current = "qr";
    setConnectError(null);
    setConnectQrLink(null);
    setConnectCodeDelivery(null);
    attemptIdRef.current = null;
    clearStoredMtprotoConnect();
    if (messengerSessionSwitchingRef.current) {
      setMessengerSwitching(false);
      bumpMessengerSession();
    }
  }, [bumpMessengerSession, clearConnectSuccessDismissTimer, refreshStatusInner, setMessengerSwitching, stopPolling]);

  // Reset add-account mode when the sheet closes.
  useEffect(() => {
    if (!connectSheetVisible) connectAddAccountRef.current = false;
  }, [connectSheetVisible]);

  const disconnectTelegramMessages = useCallback(async () => {
    logTelegramConnect("disconnect_start");
    explicitDisconnectRef.current = true;
    setUserDisconnectedTelegramMessages(true);
    notConnectedBackoffUntilRef.current = Date.now() + 120_000;
    warmupInFlightRef.current = false;
    reconnectInFlightRef.current = false;
    stopPolling();
    connectStartAbortRef.current?.abort();
    connectStartGenerationRef.current += 1;
    pollGenerationRef.current += 1;
    clearConnectSuccessDismissTimer();
    connectSuccessSyncingRef.current = false;
    setConnectSuccessSyncing(false);
    connectReadyHandledRef.current = false;
    setConnectSheetVisible(false);
    setConnectPending(false);
    attemptIdRef.current = null;
    clearStoredMtprotoConnect();
    connectAuthStateRef.current = "idle";
    setConnectAuthState("idle");
    setConnectAuthMethod("qr");
    connectAuthMethodRef.current = "qr";
    setConnectQrLink(null);
    setConnectError(null);
    setConnectCodeDelivery(null);
    lastKnownTelegramUserIdRef.current = null;
    connectedRef.current = false;
    setConnected(false);
    setConnectedTelegramUserId(null);

    try {
      const response = await fetch(buildApiUrl("/api/telegram-messages-disconnect"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        connected?: boolean;
        link_cleared?: boolean;
      };
      const sessionUsername = getLastAuthSessionPayload()?.telegram_username;
      if (sessionUsername) {
        markTelegramMessagesExplicitDisconnect(sessionUsername);
      }
      if (typeof document !== "undefined") {
        document.dispatchEvent(new CustomEvent("hsp-telegram-messages-disconnected"));
      }
      if (response.ok && json.connected === false) {
        setConnected(false);
        connectedRef.current = false;
      }
    } catch {
      const sessionUsername = getLastAuthSessionPayload()?.telegram_username;
      if (sessionUsername) {
        markTelegramMessagesExplicitDisconnect(sessionUsername);
      }
      if (typeof document !== "undefined") {
        document.dispatchEvent(new CustomEvent("hsp-telegram-messages-disconnected"));
      }
    }

    if (typeof document !== "undefined") {
      document.dispatchEvent(new CustomEvent("hsp-auth-session-updated"));
    }
    await refreshStatusInner();
    logTelegramConnect("disconnect_done");
  }, [clearConnectSuccessDismissTimer, refreshStatusInner, stopPolling]);

  const value = useMemo(
    (): TelegramMessagesConnectionCtx => ({
      isTelegramMessagesConnected,
      connectedTelegramUserId,
      emojiFetchEpoch,
      connectPending,
      connectSheetVisible,
      connectSuccessSyncing,
      connectAuthState,
      connectAuthMethod,
      connectQrLink,
      connectError,
      connectCodeDelivery,
      openConnectSheet,
      closeConnectSheet,
      refreshStatus,
      recoverTelegramMessagesSession,
      beginMtprotoConnect,
      switchMessengerAccount,
      activeMessengerSlot,
      messengerSessionEpoch,
      messengerSessionSwitching,
      submitMtprotoPhone,
      submitMtprotoCode,
      resendMtprotoCode,
      submitMtprotoPassword,
      switchToQrConnect,
      disconnectTelegramMessages,
      userDisconnectedTelegramMessages,
    }),
    [
      isTelegramMessagesConnected,
      connectedTelegramUserId,
      emojiFetchEpoch,
      connectPending,
      connectSheetVisible,
      connectSuccessSyncing,
      connectAuthState,
      connectAuthMethod,
      connectQrLink,
      connectError,
      connectCodeDelivery,
      openConnectSheet,
      closeConnectSheet,
      refreshStatus,
      recoverTelegramMessagesSession,
      beginMtprotoConnect,
      switchMessengerAccount,
      activeMessengerSlot,
      messengerSessionEpoch,
      messengerSessionSwitching,
      submitMtprotoPhone,
      submitMtprotoCode,
      resendMtprotoCode,
      submitMtprotoPassword,
      switchToQrConnect,
      disconnectTelegramMessages,
      userDisconnectedTelegramMessages,
    ],
  );

  return (
    <TelegramMessagesConnectionContext.Provider value={value}>
      {children}
      <TelegramConnectSheet />
    </TelegramMessagesConnectionContext.Provider>
  );
}

export function useTelegramMessagesConnection(): TelegramMessagesConnectionCtx {
  const ctx = useContext(TelegramMessagesConnectionContext);
  if (!ctx) {
    throw new Error("useTelegramMessagesConnection must be used within TelegramMessagesConnectionProvider");
  }
  return ctx;
}
