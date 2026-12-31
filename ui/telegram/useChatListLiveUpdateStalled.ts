import { useEffect, useState } from "react";
import {
  isChatListLiveUpdateStalled,
  subscribeChatListLiveUpdateHealth,
} from "./chatListLiveUpdateHealth";

/** True while Telegram is linked but chat-list live updates are not landing. */
export function useChatListLiveUpdateStalled(): boolean {
  const [stalled, setStalled] = useState(() => isChatListLiveUpdateStalled());

  useEffect(() => {
    const sync = () => {
      setStalled(isChatListLiveUpdateStalled());
    };
    sync();
    const unsubscribe = subscribeChatListLiveUpdateHealth(sync);
    const timer = setInterval(sync, 1_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  return stalled;
}
