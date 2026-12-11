import fs from "fs";
import type { Client } from "tdl";
import { parseCustomEmojiId, parseTdlibFileId, readCustomEmojiIdField } from "../../shared/telegramCustomEmojiId.js";
import {
  normalizeTelegramProfilePhotoMarkup,
  parseTdlibBackgroundFill,
  type TelegramProfilePhotoMarkup,
} from "../../shared/telegramProfilePhoto.js";
import { logGateway } from "./gatewayLog.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function pickFirstRecord(
  source: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> | null {
  for (const key of keys) {
    const row = asRecord(source[key]);
    if (row) return row;
  }
  return null;
}

function fileIdFromTdFile(value: unknown): number | null {
  const direct = parseTdlibFileId(value);
  if (direct != null) return direct;
  const row = asRecord(value);
  if (!row) return null;
  return parseTdlibFileId(row.id) ?? parseTdlibFileId(row.file);
}

function animationFileId(photo: Record<string, unknown>, preferSmall: boolean): number | null {
  const small = asRecord(photo.small_animation ?? photo.smallAnimation);
  const big = asRecord(photo.animation);
  const first = preferSmall ? small ?? big : big ?? small;
  if (!first) {
    return fileIdFromTdFile(photo.animation) ?? fileIdFromTdFile(photo.small_animation ?? photo.smallAnimation);
  }
  return (
    fileIdFromTdFile(first.file ?? first) ??
    fileIdFromTdFile(first.id) ??
    fileIdFromTdFile(first)
  );
}

export function profilePhotoMarkupFromTdChatPhoto(
  photo: unknown,
): TelegramProfilePhotoMarkup | null {
  return markupFromChatPhoto(asRecord(photo));
}

export function profilePhotoMarkupFromTdUser(user: unknown): TelegramProfilePhotoMarkup | null {
  const row = asRecord(user);
  if (!row) return null;
  const photo = asRecord(row.profile_photo ?? row.profilePhoto);
  return markupFromChatPhoto(photo);
}

function recordHasAnimationFlag(photo: Record<string, unknown> | null): boolean {
  if (!photo) return false;
  return photo.has_animation === true || photo.hasAnimation === true;
}

export function chatPhotoHasLoopingVisual(photo: unknown): boolean {
  const row = asRecord(photo);
  if (!row) return false;
  if (recordHasAnimationFlag(row)) return true;
  if (animationFileId(row, false) != null || animationFileId(row, true) != null) return true;
  return Boolean(asRecord(row.sticker));
}

function photoIdFromTdPhoto(photo: Record<string, unknown>): string | null {
  const raw = photo.id;
  if (typeof raw === "bigint") return raw.toString();
  if (typeof raw === "number" && Number.isFinite(raw) && raw !== 0) {
    return String(Math.trunc(raw));
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    // TDLib int64 often arrives as a decimal string.
    if (/^-?\d+$/.test(trimmed) && trimmed !== "0") return trimmed;
  }
  return null;
}

function markupFromChatPhoto(photo: Record<string, unknown> | null): TelegramProfilePhotoMarkup | null {
  if (!photo) return null;
  const sticker = asRecord(photo.sticker);
  const type = asRecord(sticker?.type);
  const customEmojiId =
    (type ? readCustomEmojiIdField(type) : null) ??
    parseCustomEmojiId(type?.custom_emoji_id) ??
    parseCustomEmojiId(type?.customEmojiId) ??
    (sticker ? readCustomEmojiIdField(sticker) : null);
  const fill = parseTdlibBackgroundFill(sticker?.background_fill ?? sticker?.backgroundFill);
  const hasAnimation =
    recordHasAnimationFlag(photo) ||
    Boolean(animationFileId(photo, true) ?? animationFileId(photo, false));
  const addedRaw = photo.added_date ?? photo.addedDate;
  const addedSec =
    typeof addedRaw === "number" && Number.isFinite(addedRaw) && addedRaw > 0
      ? Math.trunc(addedRaw)
      : typeof addedRaw === "string" && /^\d+$/.test(addedRaw.trim())
        ? Number(addedRaw.trim())
        : null;
  const added_at =
    addedSec != null && addedSec > 0 ? new Date(addedSec * 1000).toISOString() : null;
  const photo_id = photoIdFromTdPhoto(photo);
  if (!customEmojiId && !fill && !hasAnimation && !added_at && !photo_id) return null;
  return {
    custom_emoji_id: customEmojiId,
    fill,
    has_animation: hasAnimation,
    added_at,
    photo_id,
  };
}

export function pickChatPhotoFromUserFullInfo(
  full: Record<string, unknown>,
): Record<string, unknown> | null {
  return (
    pickFirstRecord(full, ["personal_photo", "personalPhoto"]) ??
    pickFirstRecord(full, ["photo"]) ??
    pickFirstRecord(full, ["public_photo", "publicPhoto"])
  );
}

export function profilePhotoHasAnimationFlag(user: Record<string, unknown> | null): boolean {
  const photo = asRecord(user?.profile_photo ?? user?.profilePhoto);
  return recordHasAnimationFlag(photo);
}

async function loadFirstUserProfilePhoto(
  client: Client,
  userId: number,
): Promise<Record<string, unknown> | null> {
  try {
    const list = (await client.invoke({
      _: "getUserProfilePhotos",
      user_id: userId,
      offset: 0,
      limit: 1,
    })) as { photos?: unknown[] };
    return Array.isArray(list.photos) ? asRecord(list.photos[0]) : null;
  } catch {
    return null;
  }
}

export async function resolveUserChatPhoto(
  client: Client,
  userId: number,
): Promise<Record<string, unknown> | null> {
  try {
    const full = (await client.invoke({
      _: "getUserFullInfo",
      user_id: userId,
    })) as Record<string, unknown>;
    const fromFull = pickChatPhotoFromUserFullInfo(full);
    if (fromFull) return fromFull;
  } catch {
    /* fall through to photo list */
  }
  return loadFirstUserProfilePhoto(client, userId);
}

export async function resolveUserProfilePhotoMarkup(
  client: Client,
  userId: number,
  user?: Record<string, unknown> | null,
  full?: Record<string, unknown> | null,
): Promise<TelegramProfilePhotoMarkup | null> {
  let photo = full ? pickChatPhotoFromUserFullInfo(full) : null;
  let source: "userFullInfo" | "getUserProfilePhotos" | "none" = photo ? "userFullInfo" : "none";
  if (!photo) {
    photo = await loadFirstUserProfilePhoto(client, userId);
    if (photo) source = "getUserProfilePhotos";
  }
  const markup = markupFromChatPhoto(photo);
  const hasAnimationFlag = profilePhotoHasAnimationFlag(user ?? null);
  const merged = markup
    ? { ...markup, has_animation: markup.has_animation || hasAnimationFlag }
    : hasAnimationFlag
      ? {
          custom_emoji_id: null,
          fill: null,
          has_animation: true,
          added_at: null,
          photo_id: null,
        }
      : null;
  if (merged) {
    logGateway("user_profile_photo_markup", {
      userId,
      source,
      customEmojiId: merged.custom_emoji_id,
      fillKind: merged.fill?.kind ?? null,
      hasAnimation: merged.has_animation,
    });
  }
  return merged ? normalizeTelegramProfilePhotoMarkup(merged) : null;
}

type TdFile = {
  local?: {
    path?: string;
    is_downloading_completed?: boolean;
    is_downloading_active?: boolean;
  };
};

const ANIMATION_DOWNLOAD_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mimeFromAnimationPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "video/mp4";
}

async function waitForLocalFile(client: Client, fileId: number): Promise<TdFile | null> {
  const deadline = Date.now() + ANIMATION_DOWNLOAD_TIMEOUT_MS;
  let syncAttempted = false;
  while (Date.now() < deadline) {
    try {
      const file = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
      if (file.local?.is_downloading_completed && file.local.path) return file;
      if (!file.local?.is_downloading_active && !file.local?.is_downloading_completed) {
        await client.invoke({
          _: "downloadFile",
          file_id: fileId,
          priority: 24,
          offset: 0,
          limit: 0,
          synchronous: syncAttempted,
        });
        syncAttempted = true;
        const refreshed = (await client.invoke({ _: "getFile", file_id: fileId })) as TdFile;
        if (refreshed.local?.is_downloading_completed && refreshed.local.path) return refreshed;
      }
    } catch {
      /* keep polling */
    }
    await sleep(150);
  }
  return null;
}

async function downloadAnimationBytes(
  client: Client,
  fileId: number,
): Promise<{ data: Buffer; mime: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await waitForLocalFile(client, fileId);
    const path = file?.local?.path;
    if (!path || !fs.existsSync(path)) continue;
    try {
      const data = fs.readFileSync(path);
      if (data.length === 0) continue;
      return { data, mime: mimeFromAnimationPath(path) };
    } catch {
      /* retry */
    }
  }
  return null;
}

export async function readUserAvatarAnimationBytes(
  client: Client,
  userId: number,
): Promise<{ data: Buffer; mime: string } | "no_avatar" | null> {
  try {
    await client.invoke({ _: "createPrivateChat", user_id: userId, force: false });
  } catch {
    /* deleted / inaccessible */
  }
  try {
    await client.invoke({ _: "openChat", chat_id: userId });
  } catch {
    /* chat not hydrated */
  }

  let user: Record<string, unknown> | null = null;
  try {
    user = (await client.invoke({ _: "getUser", user_id: userId })) as Record<string, unknown>;
  } catch {
    /* keep null */
  }
  const hasAnimationFlag = profilePhotoHasAnimationFlag(user);

  const photos: Record<string, unknown>[] = [];
  const pushPhoto = (value: unknown) => {
    const row = asRecord(value);
    if (row) photos.push(row);
  };

  pushPhoto(await resolveUserChatPhoto(client, userId));
  try {
    const chat = (await client.invoke({ _: "getChat", chat_id: userId })) as Record<string, unknown>;
    pushPhoto(chat.photo);
  } catch {
    /* chat not hydrated */
  }
  try {
    const list = (await client.invoke({
      _: "getUserProfilePhotos",
      user_id: userId,
      offset: 0,
      limit: 20,
    })) as { photos?: unknown[] };
    if (Array.isArray(list.photos)) {
      for (const photo of list.photos) pushPhoto(photo);
    }
  } catch {
    /* photo album unavailable */
  }

  const fileIds: number[] = [];
  const seen = new Set<number>();
  let photoHasAnimation = hasAnimationFlag;
  for (const photo of photos) {
    if (recordHasAnimationFlag(photo)) photoHasAnimation = true;
    for (const id of [
      animationFileId(photo, false),
      animationFileId(photo, true),
    ]) {
      if (id == null || seen.has(id)) continue;
      seen.add(id);
      fileIds.push(id);
    }
  }

  for (const fileId of fileIds) {
    const downloaded = await downloadAnimationBytes(client, fileId);
    if (downloaded) return downloaded;
  }

  logGateway("user_avatar_animation_miss", {
    userId,
    hasAnimationFlag,
    photoHasAnimation,
    photoCount: photos.length,
    fileIdCount: fileIds.length,
  });

  // Video avatars often hydrate after createPrivateChat — 503 so the client
  // retries instead of sticky 404 initials.
  if (photoHasAnimation || fileIds.length > 0) return null;
  return "no_avatar";
}
