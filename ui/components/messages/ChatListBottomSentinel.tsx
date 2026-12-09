import { useEffect, useRef, type RefObject } from "react";
import { View } from "react-native";
import { debounceLeading } from "../../util/debounceLeading";
import { useElementVisible } from "./useElementVisible";

/**
 * Fire while the spinner / tail is still ~12 rows below the viewport so the next
 * 20-row batch is already in flight before the edge (matches
 * LIST_SCROLL_CATALOG_TAIL_LEAD_ROWS × ~55px row stride).
 */
const CHAT_LIST_SENTINEL_ROOT_MARGIN_PX = "660px";
/** Match swap catalog responsiveness — one leading fire per scroll approach. */
const CHAT_LIST_SENTINEL_DEBOUNCE_MS = 0;

type Props = {
  enabled: boolean;
  onNearBottom: () => void;
};

/** Intersection-observer sentinel for chat-list near-bottom (telegram-tt / TDLib loadChats). */
export function ChatListBottomSentinel({ enabled, onNearBottom }: Props) {
  const ref = useRef<View>(null);
  const onNearBottomRef = useRef(onNearBottom);
  const debouncedRef = useRef(
    debounceLeading(() => {
      onNearBottomRef.current();
    }, CHAT_LIST_SENTINEL_DEBOUNCE_MS),
  );

  useEffect(() => {
    onNearBottomRef.current = onNearBottom;
  }, [onNearBottom]);

  const visible = useElementVisible(ref as RefObject<Element | null>, {
    rootMargin: CHAT_LIST_SENTINEL_ROOT_MARGIN_PX,
    enabled,
  });

  useEffect(() => {
    if (!enabled || !visible) return;
    debouncedRef.current();
  }, [enabled, visible]);

  return (
    <View
      ref={ref}
      style={{ width: "100%", height: 1, opacity: 0 }}
      pointerEvents="none"
    />
  );
}
