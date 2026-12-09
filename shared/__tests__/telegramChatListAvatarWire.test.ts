import assert from "node:assert/strict";
import { telegramChatListAvatarUrlForWire } from "../telegramChatListAvatarWire.ts";
import { TELEGRAM_THREAD_NO_AVATAR } from "../telegramThreadConstants.ts";

assert.equal(telegramChatListAvatarUrlForWire(null), null);
assert.equal(telegramChatListAvatarUrlForWire(""), null);
assert.equal(telegramChatListAvatarUrlForWire(TELEGRAM_THREAD_NO_AVATAR), TELEGRAM_THREAD_NO_AVATAR);
assert.equal(
  telegramChatListAvatarUrlForWire("data:image/jpeg;base64,/9j/abc"),
  null,
);
assert.equal(
  telegramChatListAvatarUrlForWire("/api/telegram-messages-avatar?user_id=1"),
  "/api/telegram-messages-avatar?user_id=1",
);

console.log("telegramChatListAvatarWire.test.ts ok");
