import assert from "node:assert/strict";
import { telegramProfilePhotoCacheVersion } from "../telegramAvatarProxyUrl.ts";
import {
  normalizeTelegramProfilePhotoMarkup,
  telegramProfilePhotoMarkupEqual,
} from "../telegramProfilePhoto.ts";

const staticA = normalizeTelegramProfilePhotoMarkup({
  id: "1001",
  has_animation: false,
});
const staticB = normalizeTelegramProfilePhotoMarkup({
  id: "1002",
  has_animation: false,
});
const sameAgain = normalizeTelegramProfilePhotoMarkup({
  photo_id: "1001",
  has_animation: false,
});

assert.ok(staticA);
assert.ok(staticB);
assert.equal(staticA!.photo_id, "1001");
assert.equal(staticB!.photo_id, "1002");
assert.equal(telegramProfilePhotoMarkupEqual(staticA, staticB), false);
assert.equal(telegramProfilePhotoMarkupEqual(staticA, sameAgain), true);
assert.equal(telegramProfilePhotoCacheVersion(staticA), "1001");
assert.equal(
  telegramProfilePhotoCacheVersion({
    custom_emoji_id: null,
    fill: null,
    has_animation: false,
    added_at: "2026-01-01T00:00:00.000Z",
    photo_id: "1001",
  }),
  "2026-01-01T00:00:00.000Z",
);

console.log("telegramProfilePhoto.test.ts ok");
