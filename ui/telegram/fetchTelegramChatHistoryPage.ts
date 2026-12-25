import { buildApiUrl } from "../../api/_base";
import { normalizeFormattedTextSegments } from "../../shared/formattedTextSegments";
import { safeTelegramUserIdForLog } from "../../shared/appLog";
import { normalizeMappedReplyMarkup } from "../../telegram/tdlib/replyMarkupMap";
import type {
  MessageChatAudioPayload,
  MessageChatContentKind,
  MessageChatHistoryItem,
  MessageChatKind,
  MessageChatWebPagePreview,
} from "../components/messages/messageChatHistoryTypes";
import {
  coalesceOutgoingStatus,
  enrichHistoryMessageDisplay,
  resolveHistoryMessageIsOutgoing,
} from "../components/messages/messageChatHistoryTypes";
import { MESSAGE_CHAT_HISTORY_PAGE_SIZE } from "../components/messages/messageChatLayout";
import { isVoiceDialogUiOpen } from "../components/messages/voiceDialogUiGate";
import { warmupTelegramChatSession } from "./warmupTelegramChatSession";
import { runQueuedNetworkFetch } from "../components/messages/networkFetchQueue";
import { logPageDisplay } from "../pageDisplayLog";
import { isIosTelegramMiniAppSync } from "../components/telegramWebApp";
import { abortIosCompetingReads } from "./iosCompetingRead";

export type ChatHistoryPageResult = {
  messages: MessageChatHistoryItem[];
  chatKind: MessageChatKind | null;
  error: string | null;
  hasMoreOlder: boolean;
  nextBeforeMessageId: number | null;
  lastReadOutboxMessageId: number | null;
  lastReadInboxMessageId: number | null;
  memberCount: number | null;
  selfUserId: number | null;
};

function normalizeChatKind(raw: unknown): MessageChatKind | null {
  if (
    raw === "private" ||
    raw === "group" ||
    raw === "supergroup" ||
    raw === "channel"
  ) {
    return raw;
  }
  return null;
}

function parseHistoryAudio(raw: unknown): MessageChatAudioPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const artist = typeof row.artist === "string" ? row.artist : "";
  const title = typeof row.title === "string" ? row.title : "";
  const duration = Number(row.duration_sec ?? row.durationSec);
  const size = Number(row.size_bytes ?? row.sizeBytes);
  const cover =
    typeof row.cover_data_url === "string" && row.cover_data_url.trim()
      ? row.cover_data_url.trim()
      : typeof row.coverDataUrl === "string" && row.coverDataUrl.trim()
        ? row.coverDataUrl.trim()
        : null;
  if (!artist && !title && !(Number.isFinite(duration) && duration > 0)) return null;
  return {
    artist,
    title,
    duration_sec: Number.isFinite(duration) && duration > 0 ? Math.trunc(duration) : 0,
    size_bytes: Number.isFinite(size) && size > 0 ? Math.trunc(size) : 0,
    cover_data_url: cover,
  };
}

function parseHistoryWebPage(raw: unknown): MessageChatWebPagePreview | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const url =
    (typeof row.url === "string" && row.url.trim()) ||
    (typeof row.display_url === "string" && row.display_url.trim()) ||
    (typeof row.displayUrl === "string" && row.displayUrl.trim()) ||
    "";
  if (!url) return null;
  const photo =
    (typeof row.photo_minithumbnail_data_url === "string" &&
      row.photo_minithumbnail_data_url.trim()) ||
    (typeof row.photoMinithumbnailDataUrl === "string" &&
      row.photoMinithumbnailDataUrl.trim()) ||
    null;
  return {
    url,
    display_url:
      typeof row.display_url === "string" && row.display_url.trim()
        ? row.display_url.trim()
        : typeof row.displayUrl === "string" && row.displayUrl.trim()
          ? row.displayUrl.trim()
          : null,
    site_name:
      typeof row.site_name === "string" && row.site_name.trim()
        ? row.site_name.trim()
        : typeof row.siteName === "string" && row.siteName.trim()
          ? row.siteName.trim()
          : null,
    title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : null,
    description:
      typeof row.description === "string" && row.description.trim()
        ? row.description.trim()
        : null,
    photo_minithumbnail_data_url: photo,
  };
}

export function normalizeHistoryMessage(
  raw: unknown,
  peerUserId: number | null | undefined,
  selfUserId: number | null | undefined,
): MessageChatHistoryItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const telegramMessageId = Number(row.telegram_message_id);
  if (!Number.isFinite(telegramMessageId)) return null;
  const text = typeof row.text === "string" ? row.text : "";
  const hasMedia = Boolean(row.has_media ?? row.hasMedia);
  const contentKindRaw = row.content_kind ?? row.contentKind;
  const contentKind =
    contentKindRaw === "text" ||
    contentKindRaw === "photo" ||
    contentKindRaw === "video" ||
    contentKindRaw === "document" ||
    contentKindRaw === "animation" ||
    contentKindRaw === "sticker" ||
    contentKindRaw === "audio" ||
    contentKindRaw === "call" ||
    contentKindRaw === "service" ||
    contentKindRaw === "other"
      ? (contentKindRaw as MessageChatContentKind)
      : undefined;
  const isCall = contentKind === "call";
  const isAudio = contentKind === "audio";
  const isService = contentKind === "service";
  if (!text.trim() && !hasMedia && !isCall && !isAudio && !isService) return null;
  const senderUserId = Number(row.sender_user_id);
  const senderChatId = Number(row.sender_chat_id);
  const safeSenderUserId = safeTelegramUserIdForLog(senderUserId) ?? null;
  const rawOutgoing = row.is_outgoing ?? row.isOutgoing;
  const isOutgoing = resolveHistoryMessageIsOutgoing({
    rawIsOutgoing: rawOutgoing,
    senderUserId: safeSenderUserId,
    peerUserId,
    selfUserId,
  });
  const outgoingRaw = row.outgoing_status ?? row.outgoingStatus;
  const outgoingStatus = coalesceOutgoingStatus(outgoingRaw, isOutgoing);
  let replyTo: MessageChatHistoryItem["reply_to"] = null;
  let replyToMessageId: number | null = null;
  const replyIdRaw = Number(row.reply_to_message_id ?? row.replyToMessageId);
  if (Number.isFinite(replyIdRaw) && replyIdRaw > 0) {
    replyToMessageId = Math.trunc(replyIdRaw);
  }
  const replyRaw = row.reply_to;
  if (replyRaw && typeof replyRaw === "object" && !Array.isArray(replyRaw)) {
    const replyRow = replyRaw as Record<string, unknown>;
    const replySenderName =
      typeof replyRow.sender_name === "string" ? replyRow.sender_name.trim() : "";
    const replyText = typeof replyRow.text === "string" ? replyRow.text.trim() : "";
    if (replyText) {
      const replySenderUserId = Number(replyRow.sender_user_id);
      replyTo = {
        sender_name: replySenderName || "…",
        sender_user_id: safeTelegramUserIdForLog(replySenderUserId) ?? null,
        text: replyText,
        text_segments: normalizeFormattedTextSegments(replyRow.text_segments),
        sender_emoji_status_custom_emoji_id:
          typeof replyRow.sender_emoji_status_custom_emoji_id === "string" &&
          replyRow.sender_emoji_status_custom_emoji_id.trim()
            ? replyRow.sender_emoji_status_custom_emoji_id.trim()
            : null,
        sender_accent_color_light:
          typeof replyRow.sender_accent_color_light === "string" &&
          replyRow.sender_accent_color_light.trim()
            ? replyRow.sender_accent_color_light.trim()
            : null,
        sender_accent_color_dark:
          typeof replyRow.sender_accent_color_dark === "string" &&
          replyRow.sender_accent_color_dark.trim()
            ? replyRow.sender_accent_color_dark.trim()
            : null,
        thumbnail_data_url:
          typeof replyRow.thumbnail_data_url === "string" &&
          replyRow.thumbnail_data_url.trim()
            ? replyRow.thumbnail_data_url.trim()
            : typeof replyRow.thumbnailDataUrl === "string" &&
                replyRow.thumbnailDataUrl.trim()
              ? replyRow.thumbnailDataUrl.trim()
              : null,
      };
    }
  }
  return enrichHistoryMessageDisplay({
    telegram_message_id: telegramMessageId,
    text,
    text_segments: normalizeFormattedTextSegments(row.text_segments),
    sent_at: typeof row.sent_at === "string" ? row.sent_at : "",
    sender_name: typeof row.sender_name === "string" ? row.sender_name : "",
    sender_user_id: safeSenderUserId,
    sender_chat_id: Number.isFinite(senderChatId) ? senderChatId : null,
    sender_is_channel: Boolean(row.sender_is_channel),
    sender_author_signature:
      typeof row.sender_author_signature === "string" && row.sender_author_signature.trim()
        ? row.sender_author_signature.trim()
        : null,
    sender_emoji_status_custom_emoji_id:
      typeof row.sender_emoji_status_custom_emoji_id === "string" &&
      row.sender_emoji_status_custom_emoji_id.trim()
        ? row.sender_emoji_status_custom_emoji_id.trim()
        : null,
    sender_accent_color_light:
      typeof row.sender_accent_color_light === "string" && row.sender_accent_color_light.trim()
        ? row.sender_accent_color_light.trim()
        : null,
    sender_accent_color_dark:
      typeof row.sender_accent_color_dark === "string" && row.sender_accent_color_dark.trim()
        ? row.sender_accent_color_dark.trim()
        : null,
    is_outgoing: isOutgoing,
    outgoing_status: outgoingStatus,
    content_kind: contentKind,
    has_media: hasMedia,
    media_width: Number.isFinite(Number(row.media_width ?? row.mediaWidth))
      ? Number(row.media_width ?? row.mediaWidth)
      : null,
    media_height: Number.isFinite(Number(row.media_height ?? row.mediaHeight))
      ? Number(row.media_height ?? row.mediaHeight)
      : null,
    reply_to: replyTo,
    reply_to_message_id: replyToMessageId,
    web_page: parseHistoryWebPage(row.web_page ?? row.webPage),
    call_success: isCall ? Boolean(row.call_success ?? row.callSuccess) : undefined,
    audio: parseHistoryAudio(row.audio),
    reply_markup: normalizeMappedReplyMarkup(row.reply_markup ?? row.replyMarkup),
    service_notice: (() => {
      const rawNotice = row.service_notice ?? row.serviceNotice;
      if (!rawNotice || typeof rawNotice !== "object" || Array.isArray(rawNotice)) {
        return null;
      }
      const notice = rawNotice as Record<string, unknown>;
      const actorName =
        typeof notice.actor_name === "string"
          ? notice.actor_name.trim()
          : typeof notice.actorName === "string"
            ? notice.actorName.trim()
            : "";
      if (!actorName) return null;
      const actorIdRaw = Number(notice.actor_user_id ?? notice.actorUserId);
      return {
        kind: notice.kind === "chat_leave" ? ("chat_leave" as const) : ("chat_join" as const),
        actor_user_id:
          Number.isFinite(actorIdRaw) && actorIdRaw !== 0 ? Math.trunc(actorIdRaw) : null,
        actor_name: actorName,
      };
    })(),
  });
}

export function isTransientHistoryFetchError(error: string | null | undefined): boolean {
  if (!error) return false;
  if (
    error === "session_not_ready" ||
    error === "history_unavailable" ||
    error === "gateway_unreachable" ||
    error === "history_failed" ||
    error === "gateway_timeout_retry" ||
    error === "network_fetch_queue_cleared" ||
    error === "network_error" ||
    error === "not_found" ||
    /chat not found/i.test(error)
  ) {
    return true;
  }
  return /^HTTP_50[234]$/.test(error);
}

const HISTORY_FETCH_BACKGROUND_TIMEOUT_MS = 8_000;
const backgroundHistoryAborts = new Set<AbortController>();
/** Chat the user currently has open — other chats must not start gateway history. */
let activeOpenHistoryChatId: number | null = null;

export function abortBackgroundHistoryFetches(): void {
  for (const controller of [...backgroundHistoryAborts]) {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }
  backgroundHistoryAborts.clear();
}

export function setActiveOpenHistoryChatId(chatId: number | null): void {
  activeOpenHistoryChatId =
    chatId != null && Number.isFinite(chatId) ? Math.trunc(chatId) : null;
}

export function getActiveOpenHistoryChatId(): number | null {
  return activeOpenHistoryChatId;
}

function emptyHistoryError(error: string): ChatHistoryPageResult {
  return {
    messages: [],
    chatKind: null,
    error,
    hasMoreOlder: false,
    nextBeforeMessageId: null,
    lastReadOutboxMessageId: null,
    lastReadInboxMessageId: null,
    memberCount: null,
    selfUserId: null,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type HistoryWireJson = {
  ok?: boolean;
  messages?: unknown[];
  chat_kind?: unknown;
  member_count?: unknown;
  has_more_older?: boolean;
  next_before_message_id?: number;
  last_read_outbox_message_id?: number;
  last_read_inbox_message_id?: number;
  self_user_id?: number;
  error?: string;
};

type IosHistoryPaint = (chatId: number, page: ChatHistoryPageResult) => void;
let iosHistoryPaint: IosHistoryPaint | null = null;

/** Compact iOS chat paints from the frame load itself, before the promise resumes. */
export function setIosHistoryPaint(listener: IosHistoryPaint | null): void {
  iosHistoryPaint = listener;
}

/**
 * Around-message / around-unread pages are viewport slices. Trust the gateway
 * EOF flag: a filled `older_above` budget stays open, and a short older slice
 * (start of chat) must close so the top load line does not appear.
 */
function keepAroundWindowOlderPagination(
  page: ChatHistoryPageResult,
  aroundWindow: boolean,
): ChatHistoryPageResult {
  if (!aroundWindow || page.error || page.messages.length === 0) return page;
  if (!page.hasMoreOlder) {
    return { ...page, nextBeforeMessageId: null };
  }
  const oldestId = page.messages[0]!.telegram_message_id;
  return {
    ...page,
    nextBeforeMessageId:
      page.nextBeforeMessageId != null && page.nextBeforeMessageId > 0
        ? page.nextBeforeMessageId
        : oldestId > 0
          ? oldestId
          : page.nextBeforeMessageId,
  };
}

function historyPageFromWire(
  json: HistoryWireJson,
  peerUserId: number | null | undefined,
  aroundWindow = false,
): ChatHistoryPageResult {
  const rows: MessageChatHistoryItem[] = [];
  const selfUserRaw = Number(json.self_user_id);
  const selfUserId =
    Number.isFinite(selfUserRaw) && selfUserRaw > 0
      ? safeTelegramUserIdForLog(selfUserRaw) ?? null
      : null;
  if (Array.isArray(json.messages)) {
    for (const raw of json.messages) {
      const row = normalizeHistoryMessage(raw, peerUserId, selfUserId);
      if (row) rows.push(row);
    }
  }
  const lastReadRaw = Number(json.last_read_outbox_message_id);
  const lastReadInboxRaw = Number(json.last_read_inbox_message_id);
  const memberRaw = Number(json.member_count);
  return keepAroundWindowOlderPagination(
    {
      messages: rows,
      chatKind: normalizeChatKind(json.chat_kind),
      error: null,
      hasMoreOlder: Boolean(json.has_more_older),
      nextBeforeMessageId:
        typeof json.next_before_message_id === "number" &&
        Number.isFinite(json.next_before_message_id) &&
        json.next_before_message_id > 0
          ? json.next_before_message_id
          : null,
      lastReadOutboxMessageId:
        Number.isFinite(lastReadRaw) && lastReadRaw > 0 ? lastReadRaw : null,
      lastReadInboxMessageId:
        Number.isFinite(lastReadInboxRaw) && lastReadInboxRaw > 0
          ? lastReadInboxRaw
          : null,
      memberCount:
        Number.isFinite(memberRaw) && memberRaw > 0 ? Math.trunc(memberRaw) : null,
      selfUserId,
    },
    aroundWindow,
  );
}

function pinIosHistoryLine(text: string): void {
  if (typeof document === "undefined" || !document.body) return;
  let el = document.getElementById("hsp-ios-history-pin");
  if (!el) {
    el = document.createElement("div");
    el.id = "hsp-ios-history-pin";
    el.style.cssText =
      "position:fixed;left:4%;right:4%;bottom:72px;z-index:1000002;background:#111;color:#b6f5b6;font:11px/14px ui-monospace,monospace;padding:6px 8px;white-space:pre-wrap;pointer-events:none";
    document.body.appendChild(el);
  }
  const d = new Date();
  const clock = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
  el.textContent = `${clock} ${text}`;
}

/**
 * iOS WKWebView delivers this 200 and then never runs the async continuation
 * (fetch, XHR, worker, script, iframe — server 200 at 14:15:23, panel stays on
 * fetch_iframe). Read the body on this turn so paint does not wait for a callback.
 */
function wireMessageLine(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  const row = raw as Record<string, unknown>;
  const text = typeof row.text === "string" ? row.text.trim() : "";
  if (text) return text;
  if (row.has_media === true || row.hasMedia === true) return "Media";
  return "";
}

/** Visible list that paints when this turn ends, before React renders the rows. */
function paintIosHistoryDom(json: HistoryWireJson): void {
  if (typeof document === "undefined" || !document.body) return;
  const rows = Array.isArray(json.messages) ? json.messages : [];
  let el = document.getElementById("hsp-ios-history-paint");
  if (!el) {
    el = document.createElement("div");
    el.id = "hsp-ios-history-paint";
    el.style.cssText =
      "position:fixed;left:0;right:0;top:38%;bottom:148px;z-index:999999;overflow:auto;background:#000;color:#fff;font:15px/20px -apple-system,BlinkMacSystemFont,sans-serif;padding:8px 12px;-webkit-overflow-scrolling:touch";
    document.body.appendChild(el);
  }
  el.replaceChildren();
  for (const raw of rows) {
    const lineText = wireMessageLine(raw);
    if (!lineText) continue;
    const line = document.createElement("div");
    line.style.cssText =
      "margin:6px 0;padding:8px 10px;border-radius:12px;background:#1c1c1e;white-space:pre-wrap;word-break:break-word";
    line.textContent = lineText;
    el.appendChild(line);
  }
}

async function loadHistoryViaText(
  url: string,
  chatId: number,
  signal?: AbortSignal,
): Promise<{ status: number; bytes: number; json: HistoryWireJson }> {
  abortIosCompetingReads();
  pinIosHistoryLine(`messages_history_text_send chatId=${chatId}`);
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
    signal,
  });
  const text = await response.text();
  let json: HistoryWireJson = {};
  try {
    json = text ? (JSON.parse(text) as HistoryWireJson) : {};
  } catch {
    json = {};
  }
  const count = Array.isArray(json.messages) ? json.messages.length : 0;
  if (json.ok === true && count > 0) {
    paintIosHistoryDom(json);
  }
  pinIosHistoryLine(
    `messages_history_text_hit chatId=${chatId} status=${response.status} bytes=${text.length} count=${count}`,
  );
  logPageDisplay("messages_history_text_hit", {
    chatId,
    status: response.status,
    bytes: text.length,
    count,
  });
  // Let the browser paint the lines. React's setState stays on the next turn.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  return { status: response.status, bytes: text.length, json };
}

async function fetchTelegramChatHistoryPageOnce(
  chatId: number,
  limit: number,
  peerUserId: number | null | undefined,
  beforeMessageId?: number | null,
  sinceMessageId?: number | null,
  aroundUnread = false,
  aroundMessageId?: number | null,
  olderAbove?: number | null,
  newerBelow?: number | null,
  options?: { background?: boolean },
): Promise<ChatHistoryPageResult> {
  const params = new URLSearchParams({
    chat_id: String(chatId),
    limit: String(limit),
  });
  if (
    typeof beforeMessageId === "number" &&
    Number.isFinite(beforeMessageId) &&
    beforeMessageId > 0
  ) {
    params.set("before_message_id", String(beforeMessageId));
  }
  if (
    typeof sinceMessageId === "number" &&
    Number.isFinite(sinceMessageId) &&
    sinceMessageId > 0
  ) {
    params.set("since_message_id", String(sinceMessageId));
  }
  if (aroundUnread) {
    params.set("around_unread", "1");
  }
  if (
    typeof aroundMessageId === "number" &&
    Number.isFinite(aroundMessageId) &&
    aroundMessageId > 0
  ) {
    params.set("around_message_id", String(aroundMessageId));
  }
  if (
    typeof olderAbove === "number" &&
    Number.isFinite(olderAbove) &&
    olderAbove >= 0
  ) {
    params.set("older_above", String(Math.trunc(olderAbove)));
  }
  if (
    typeof newerBelow === "number" &&
    Number.isFinite(newerBelow) &&
    newerBelow >= 0
  ) {
    params.set("newer_below", String(Math.trunc(newerBelow)));
  }
  const url = buildApiUrl(`/api/telegram-messages-history?${params.toString()}`);
  return runQueuedNetworkFetch(
    async () => {
  // A previous chat's older-page waiter can still be queued after the user
  // switches. Starting it here occupies the single TDLib worker and the newly
  // opened chat sits on a spinner (prod: 8–45s until first paint).
  if (
    options?.background !== true &&
    activeOpenHistoryChatId != null &&
    Math.trunc(chatId) !== activeOpenHistoryChatId
  ) {
    logPageDisplay("messages_history_fetch_dropped_chat_switch", {
      chatId,
      activeChatId: activeOpenHistoryChatId,
      limit,
    });
    return emptyHistoryError("open_chat_switched");
  }
  const controller = new AbortController();
  if (options?.background === true) {
    backgroundHistoryAborts.add(controller);
  }
  const openAbandonSignal =
    options?.background === true ? null : takeForegroundHistoryAbort(chatId);
  const onOpenAbandoned = () => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  };
  if (openAbandonSignal) {
    if (openAbandonSignal.aborted) onOpenAbandoned();
    else openAbandonSignal.addEventListener("abort", onOpenAbandoned, { once: true });
  }
  // Foreground open must stay alive until the gateway writes the body.
  // Aborting at 22s left the TDLib call running (observed 42s) and the next
  // iOS open queued behind it. Background warming still has a short cap.
  const timer =
    options?.background === true
      ? setTimeout(() => controller.abort(), HISTORY_FETCH_BACKGROUND_TIMEOUT_MS)
      : null;
  const sentAt = Date.now();
  // Web + iOS: drop in-flight chat-list / profile bodies so the open history
  // request is not stuck behind multi-MB forceFull pages. Open-chat warmup is
  // protectFromAbort and must stay alive.
  if (options?.background !== true) {
    abortIosCompetingReads();
  }
  logPageDisplay("messages_history_fetch_dispatch", {
    chatId,
    limit,
    background: options?.background === true,
    aroundUnread,
    aroundMessageId:
      typeof aroundMessageId === "number" && aroundMessageId > 0
        ? aroundMessageId
        : undefined,
  });
  try {
    let json: HistoryWireJson | null = null;
    let httpStatus = 0;
    if (isIosTelegramMiniAppSync() && options?.background !== true) {
      // Sync XHR at 16:37:04 never returned to the screen (server 200 in 108ms).
      // Draw the lines in the same turn the body text arrives, then yield.
      logPageDisplay("messages_history_fetch_text", { chatId, limit });
      const delivered = await loadHistoryViaText(url, chatId, controller.signal);
      // End the turn so WKWebView paints the DOM list. React setState in this
      // same turn never reached the screen (16:37:04 server 200, panel stuck).
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (
        delivered.json.ok === true &&
        Array.isArray(delivered.json.messages) &&
        delivered.json.messages.length > 0
      ) {
        iosHistoryPaint?.(
          chatId,
          historyPageFromWire(
            delivered.json,
            peerUserId,
            aroundUnread ||
              (typeof aroundMessageId === "number" && aroundMessageId > 0),
          ),
        );
      }
      json = delivered.json;
      httpStatus = delivered.status;
      logPageDisplay("messages_history_fetch_response", {
        chatId,
        status: delivered.status,
        elapsedMs: Date.now() - sentAt,
        background: false,
        sync: true,
      });
      logPageDisplay("messages_history_fetch_body_bytes", {
        chatId,
        bytes: delivered.bytes,
        elapsedMs: Date.now() - sentAt,
        background: false,
      });
    }
    if (json == null) {
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        signal: controller.signal,
      });
      httpStatus = response.status;
      const contentLengthRaw = response.headers.get("content-length");
      logPageDisplay("messages_history_fetch_response", {
        chatId,
        status: response.status,
        elapsedMs: Date.now() - sentAt,
        background: options?.background === true,
        contentLength: contentLengthRaw ?? undefined,
      });
      json = (await response.json().catch(() => ({}))) as HistoryWireJson;
      if (controller.signal.aborted) {
        return emptyHistoryError("gateway_timeout_retry");
      }
    }
    logPageDisplay("messages_history_fetch_body", {
      chatId,
      count: Array.isArray(json.messages) ? json.messages.length : 0,
      ok: json.ok === true,
      error: typeof json.error === "string" ? json.error : undefined,
      status: httpStatus,
      elapsedMs: Date.now() - sentAt,
      background: options?.background === true,
    });
    if (httpStatus < 200 || httpStatus >= 300 || !json.ok) {
      return emptyHistoryError(json.error || `HTTP_${httpStatus}`);
    }
    // Neighbor history JSON can be huge — normalizing mid-Join freezes WebRTC/Close.
    if (options?.background && isVoiceDialogUiOpen()) {
      return emptyHistoryError("voice_dialog_open");
    }
    const rows: MessageChatHistoryItem[] = [];
    const selfUserRaw = Number(json.self_user_id);
    const selfUserId =
      Number.isFinite(selfUserRaw) && selfUserRaw > 0
        ? safeTelegramUserIdForLog(selfUserRaw) ?? null
        : null;
    if (Array.isArray(json.messages)) {
      for (const raw of json.messages) {
        const row = normalizeHistoryMessage(raw, peerUserId, selfUserId);
        if (row) rows.push(row);
      }
    }
    const lastReadRaw = Number(json.last_read_outbox_message_id);
    const lastReadInboxRaw = Number(json.last_read_inbox_message_id);
    const memberRaw = Number(json.member_count);
    return keepAroundWindowOlderPagination(
      {
        messages: rows,
        chatKind: normalizeChatKind(json.chat_kind),
        error: null,
        hasMoreOlder: Boolean(json.has_more_older),
        nextBeforeMessageId:
          typeof json.next_before_message_id === "number" &&
          Number.isFinite(json.next_before_message_id) &&
          json.next_before_message_id > 0
            ? json.next_before_message_id
            : null,
        lastReadOutboxMessageId:
          Number.isFinite(lastReadRaw) && lastReadRaw > 0 ? lastReadRaw : null,
        lastReadInboxMessageId:
          Number.isFinite(lastReadInboxRaw) && lastReadInboxRaw > 0
            ? lastReadInboxRaw
            : null,
        memberCount:
          Number.isFinite(memberRaw) && memberRaw > 0 ? Math.trunc(memberRaw) : null,
        selfUserId,
      },
      aroundUnread ||
        (typeof aroundMessageId === "number" && aroundMessageId > 0),
    );
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === "AbortError";
    const message = err instanceof Error ? err.message : String(err);
    if (isIosTelegramMiniAppSync() && options?.background !== true) {
      pinIosHistoryLine(
        `messages_history_sync_error chatId=${chatId} ${aborted ? "aborted" : message}`,
      );
      logPageDisplay("messages_history_sync_error", {
        chatId,
        message: aborted ? "aborted" : message,
      });
    }
    return emptyHistoryError(
      aborted && message === "network_fetch_queue_cleared"
        ? "network_fetch_queue_cleared"
        : aborted
          ? "gateway_timeout_retry"
          : "network_error",
    );
  } finally {
    if (timer != null) clearTimeout(timer);
    backgroundHistoryAborts.delete(controller);
    if (openAbandonSignal) {
      openAbandonSignal.removeEventListener("abort", onOpenAbandoned);
    }
  }
    },
    { priority: options?.background === true ? "normal" : "critical" },
  ).catch((err: unknown) => {
    // Waiter dropped via clearQueuedNormalNetworkFetches — fn never ran.
    const message = err instanceof Error ? err.message : String(err);
    const aborted = err instanceof DOMException && err.name === "AbortError";
    return emptyHistoryError(
      aborted && message === "network_fetch_queue_cleared"
        ? "network_fetch_queue_cleared"
        : aborted
          ? "gateway_timeout_retry"
          : "network_error",
    );
  });
}

const HISTORY_FETCH_MAX_ATTEMPTS = 3;
const HISTORY_FETCH_RETRY_BASE_MS = 400;

const foregroundHistoryFlights = new Map<string, Promise<ChatHistoryPageResult>>();
const foregroundHistoryAbortByChat = new Map<number, AbortController>();

function takeForegroundHistoryAbort(chatId: number): AbortSignal {
  const id = Math.trunc(chatId);
  const prev = foregroundHistoryAbortByChat.get(id);
  if (prev) {
    try {
      prev.abort();
    } catch {
      /* ignore */
    }
  }
  const next = new AbortController();
  foregroundHistoryAbortByChat.set(id, next);
  return next.signal;
}

/** Drop a foreground history promise the WebView never delivered, so the next open can fetch. */
export function abandonForegroundHistoryFlightsForChat(chatId: number): void {
  const id = Math.trunc(chatId);
  const prefix = `${id}:`;
  for (const key of foregroundHistoryFlights.keys()) {
    if (key.startsWith(prefix)) foregroundHistoryFlights.delete(key);
  }
  const abort = foregroundHistoryAbortByChat.get(id);
  if (abort) {
    try {
      abort.abort();
    } catch {
      /* ignore */
    }
    foregroundHistoryAbortByChat.delete(id);
  }
}

/** Stop every other chat's in-flight open history so the selected chat owns the gateway. */
export function abandonForegroundHistoryFlightsExcept(chatId: number): void {
  const keep = Math.trunc(chatId);
  for (const key of [...foregroundHistoryFlights.keys()]) {
    const id = Number(key.split(":")[0]);
    if (Number.isFinite(id) && id !== keep) {
      abandonForegroundHistoryFlightsForChat(id);
    }
  }
  for (const id of [...foregroundHistoryAbortByChat.keys()]) {
    if (id !== keep) abandonForegroundHistoryFlightsForChat(id);
  }
}

function foregroundHistoryFlightKey(
  chatId: number,
  limit: number,
  beforeMessageId?: number | null,
  sinceMessageId?: number | null,
  aroundUnread = false,
  aroundMessageId?: number | null,
): string {
  return [
    chatId,
    limit,
    beforeMessageId ?? "",
    sinceMessageId ?? "",
    aroundUnread ? 1 : 0,
    aroundMessageId ?? "",
  ].join(":");
}

/** Fetch one history page, retrying transient gateway / API failures. */
export async function fetchTelegramChatHistoryPage(
  chatId: number,
  limit: number,
  peerUserId: number | null | undefined,
  beforeMessageId?: number | null,
  sinceMessageId?: number | null,
  aroundUnread = false,
  aroundMessageId?: number | null,
  olderAbove?: number | null,
  newerBelow?: number | null,
  options?: { background?: boolean },
): Promise<ChatHistoryPageResult> {
  if (options?.background !== true) {
    const flightKey = foregroundHistoryFlightKey(
      chatId,
      limit,
      beforeMessageId,
      sinceMessageId,
      aroundUnread,
      aroundMessageId,
    );
    const existing = foregroundHistoryFlights.get(flightKey);
    if (existing) return existing;
    const flight = fetchTelegramChatHistoryPageBody(
      chatId,
      limit,
      peerUserId,
      beforeMessageId,
      sinceMessageId,
      aroundUnread,
      aroundMessageId,
      olderAbove,
      newerBelow,
      options,
    ).finally(() => {
      if (foregroundHistoryFlights.get(flightKey) === flight) {
        foregroundHistoryFlights.delete(flightKey);
      }
    });
    foregroundHistoryFlights.set(flightKey, flight);
    return flight;
  }
  return fetchTelegramChatHistoryPageBody(
    chatId,
    limit,
    peerUserId,
    beforeMessageId,
    sinceMessageId,
    aroundUnread,
    aroundMessageId,
    olderAbove,
    newerBelow,
    options,
  );
}

async function fetchTelegramChatHistoryPageBody(
  chatId: number,
  limit: number,
  peerUserId: number | null | undefined,
  beforeMessageId?: number | null,
  sinceMessageId?: number | null,
  aroundUnread = false,
  aroundMessageId?: number | null,
  olderAbove?: number | null,
  newerBelow?: number | null,
  options?: { background?: boolean },
): Promise<ChatHistoryPageResult> {
  let lastResult: ChatHistoryPageResult | null = null;
  for (let attempt = 0; attempt < HISTORY_FETCH_MAX_ATTEMPTS; attempt += 1) {
    const result = await fetchTelegramChatHistoryPageOnce(
      chatId,
      limit,
      peerUserId,
      beforeMessageId,
      sinceMessageId,
      aroundUnread,
      aroundMessageId,
      olderAbove,
      newerBelow,
      options,
    );
    if (!result.error) return result;
    lastResult = result;
    if (
      !isTransientHistoryFetchError(result.error) ||
      // The aborted request is still running on the gateway. A second call
      // queues behind it and the spinner never reads a body.
      result.error === "gateway_timeout_retry" ||
      attempt >= HISTORY_FETCH_MAX_ATTEMPTS - 1
    ) {
      return result;
    }
    await sleepMs(HISTORY_FETCH_RETRY_BASE_MS * (attempt + 1));
  }
  return (
    lastResult ?? {
      messages: [],
      chatKind: null,
      error: "history_unavailable",
      hasMoreOlder: false,
      nextBeforeMessageId: null,
      lastReadOutboxMessageId: null,
      lastReadInboxMessageId: null,
      memberCount: null,
      selfUserId: null,
    }
  );
}

/** First history page with optional gateway warmup retry. */
export async function loadTelegramChatHistoryFirstPage(
  chatId: number,
  peerUserId: number | null | undefined,
  options?: {
    warmup?: boolean;
    limit?: number;
    aroundUnread?: boolean;
    aroundMessageId?: number | null;
    olderAbove?: number | null;
    newerBelow?: number | null;
    background?: boolean;
  },
): Promise<ChatHistoryPageResult> {
  const aroundUnread = options?.aroundUnread === true;
  const aroundMessageId = options?.aroundMessageId ?? null;
  const olderAbove = options?.olderAbove ?? null;
  const newerBelow = options?.newerBelow ?? null;
  const background = options?.background === true;
  const iosWebKit = isIosTelegramMiniAppSync();
  const limit =
    typeof options?.limit === "number" &&
    Number.isFinite(options.limit) &&
    options.limit > 0
      ? Math.trunc(options.limit)
      : MESSAGE_CHAT_HISTORY_PAGE_SIZE;
  // iOS: open the peer on the gateway BEFORE history. A parallel warmup used to
  // register as a competing read and get aborted when history dispatched, then
  // getChatHistory returned 502 (chat not ready) while Desktop raced fine.
  if (options?.warmup !== false && !background && iosWebKit) {
    await warmupTelegramChatSession(chatId, { protectFromAbort: true });
  }
  // Desktop: keep parallel warmup, but protect it from the open-history abort.
  const warmupPromise =
    options?.warmup !== false && !background && !iosWebKit
      ? warmupTelegramChatSession(chatId, { protectFromAbort: true })
      : Promise.resolve();
  const fetchArgs = [
    chatId,
    limit,
    peerUserId,
    null,
    null,
    aroundUnread,
    aroundMessageId,
    olderAbove,
    newerBelow,
    { background },
  ] as const;
  let result = await fetchTelegramChatHistoryPage(...fetchArgs);
  if (
    result.error === "session_not_ready" ||
    result.error === "history_unavailable" ||
    result.error === "history_failed" ||
    result.error === "not_found" ||
    result.error === "HTTP_502" ||
    result.error === "HTTP_503" ||
    result.error === "HTTP_504" ||
    (typeof result.error === "string" && /chat not found/i.test(result.error))
  ) {
    await warmupPromise;
    await warmupTelegramChatSession(chatId, { protectFromAbort: true });
    result = await fetchTelegramChatHistoryPage(...fetchArgs);
  }
  return result;
}

/** Live tail sync — only messages newer than sinceMessageId. */
export async function fetchTelegramChatHistorySince(
  chatId: number,
  sinceMessageId: number,
  limit: number,
  peerUserId: number | null | undefined,
): Promise<ChatHistoryPageResult> {
  return fetchTelegramChatHistoryPage(chatId, limit, peerUserId, null, sinceMessageId);
}
